/*!
 * tc-bridge.js — Trimble Connect 扩展桥接层
 *
 * 独立打开时（file:// 或本地静态服务）什么都不做，界面保持"本地演示模式"。
 * 被 Connect 以 iframe 方式嵌入时，加载官方 Workspace API，连上父窗口，
 * 注册左侧菜单，并把 Connect 的事件转发成页面事件：
 *
 *     tc:ready      { project }
 *     tc:selection  { count, selection }   ← 3D 视口选择变化
 *     tc:command    'export' | 'columns' | 'selection' | 'open'
 *
 * 视口选择通过 viewer.getSelection() + viewer.getObjectProperties() 读取，
 * 返回与 IFC 解析结果同构的对象数组，交给 app.js 统一成表格/汇总。
 */
(function () {
  'use strict';

  var SDK_URL = 'https://components.connect.trimble.com/trimble-connect-workspace-api/index.js';
  var api = null;
  var project = null;
  var selectionCount = 0;

  // 便于在没有 Connect 租户时用假 API 做端到端测试：window.__TC_MOCK__ + ?tc-mock=1
  var MOCK = window.__TC_MOCK__ || null;
  var forceMock = /[?&]tc-mock=1/.test(window.location.search);

  function emit(name, detail) {
    try {
      window.dispatchEvent(new CustomEvent(name, { detail: detail }));
    } catch (error) {
      /* very old browsers: ignore */
    }
  }

  function setStatus(message) {
    if (api && api.extension && typeof api.extension.setStatusMessage === 'function') {
      try { api.extension.setStatusMessage(message); } catch (error) { /* ignore */ }
    }
  }

  function loadSdk() {
    return new Promise(function (resolve, reject) {
      if (window.TrimbleConnectWorkspace) return resolve(window.TrimbleConnectWorkspace);
      var script = document.createElement('script');
      script.src = SDK_URL;
      script.async = true;
      script.onload = function () { resolve(window.TrimbleConnectWorkspace); };
      script.onerror = function () { reject(new Error('Workspace API 加载失败')); };
      document.head.appendChild(script);
    });
  }

  function absolute(relative) {
    try { return new URL(relative, window.location.href).href; } catch (error) { return relative; }
  }

  /* ------------------------------------------------------------ selection */
  function normalizeSelection(selection) {
    var models = [];
    if (Array.isArray(selection)) {
      selection.forEach(function (item) {
        if (!item || !item.modelId) return;
        models.push({
          modelId: item.modelId,
          ids: Array.isArray(item.objectRuntimeIds) ? item.objectRuntimeIds : []
        });
      });
    } else if (selection && Array.isArray(selection.models)) {
      selection.models.forEach(function (item) {
        if (!item || !item.modelId) return;
        models.push({
          modelId: item.modelId,
          ids: Array.isArray(item.objectRuntimeIds) ? item.objectRuntimeIds : []
        });
      });
    }
    return models;
  }

  function countSelection(selection) {
    var models = normalizeSelection(selection);
    var count = 0;
    models.forEach(function (model) { count += model.ids.length; });
    return count;
  }

  function normalizeObject(item, modelId) {
    return {
      modelId: modelId,
      runtimeId: item.id,
      className: item.class || '',
      name: (item.product && item.product.name) || '',
      objectType: (item.product && item.product.objectType) || '',
      psets: (item.properties || []).map(function (set) {
        return {
          name: set.name || '',
          properties: (set.properties || []).map(function (property) {
            return { name: property.name, value: property.value, type: property.type };
          })
        };
      })
    };
  }

  /**
   * 读取 3D 视图当前选中的构件，返回与 IfcLite.parse 的 rows 同构的对象。
   */
  async function readSelection() {
    if (!api || !api.viewer) throw new Error('未连接 Trimble Connect 3D 视图');
    var selection = await api.viewer.getSelection();
    var models = normalizeSelection(selection);
    var objects = [];

    for (var i = 0; i < models.length; i++) {
      var modelId = models[i].modelId;
      var ids = models[i].ids;
      if (!ids.length) continue;
      var props = await api.viewer.getObjectProperties(modelId, ids);
      (props || []).forEach(function (item) {
        objects.push(normalizeObject(item, modelId));
      });
    }
    return objects;
  }

  function rememberSelection(selection) {
    selectionCount = countSelection(selection);
    emit('tc:selection', { count: selectionCount, selection: selection });
  }

  /* --------------------------------------------------------------- events */
  function onEvent(event, args) {
    var data = args && args.data !== undefined ? args.data : args;

    if (event === 'viewer.onSelectionChanged') {
      rememberSelection(data);
      return;
    }

    if (event === 'extension.command') {
      var command = (data && data.command) || data;
      if (command === 'summary_export') emit('tc:command', 'export');
      else if (command === 'summary_columns') emit('tc:command', 'columns');
      else if (command === 'summary_selection') emit('tc:command', 'selection');
      else emit('tc:command', 'open');
    }

    if (event === 'extension.accessToken') {
      // 本扩展只读视口数据，不向 Connect 申请额外 API 权限
    }
  }

  function registerMenu() {
    if (!api || !api.ui || typeof api.ui.setMenu !== 'function') return;
    var icon = absolute('icon.svg');
    try {
      api.ui.setMenu({
        title: '构件筛选汇总',
        icon: icon,
        command: 'summary_open',
        subMenus: [
          { title: '读取视口选择', icon: icon, command: 'summary_selection' },
          { title: '导出 Excel', icon: icon, command: 'summary_export' },
          { title: '属性列', icon: icon, command: 'summary_columns' }
        ]
      });
    } catch (error) {
      console.warn('[TC] setMenu 失败', error);
    }
  }

  async function init() {
    if (window.parent === window && !forceMock) return; // 独立运行
    try {
      var sdk = MOCK;
      if (!sdk) sdk = await loadSdk();
      if (!sdk || typeof sdk.connect !== 'function') return;

      api = await sdk.connect(window.parent, onEvent, 15000);
      emit('tc:ready', { project: project });
      registerMenu();

      if (api.project && typeof api.project.getProject === 'function') {
        api.project.getProject().then(function (info) {
          project = info || null;
          emit('tc:ready', { project: project });
          setStatus('已连接项目：' + ((info && info.name) || ''));
        }).catch(function () { /* 项目信息可选 */ });
      }

      // 打开扩展时先同步一次当前选择，徽标不至于显示 0
      if (api.viewer && typeof api.viewer.getSelection === 'function') {
        try {
          rememberSelection(await api.viewer.getSelection());
        } catch (error) {
          console.warn('[TC] 读取初始选择失败', error);
        }
      }

      setStatus('构件筛选汇总已就绪');
    } catch (error) {
      console.warn('[TC] 未能在 Trimble Connect 中初始化：', error);
    }
  }

  window.TCBridge = {
    init: init,
    readSelection: readSelection,
    getSelectionCount: function () { return selectionCount; },
    setStatus: setStatus,
    getApi: function () { return api; },
    getProject: function () { return project; }
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
