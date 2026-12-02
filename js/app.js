/*!
 * app.js — 构件筛选汇总
 * 纯前端：IFC 解析 → 属性筛选 → 分组汇总 → Excel / CSV 导出。
 */
(function () {
  'use strict';

  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  var $$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };

  var EMBEDDED = window !== window.parent;

  /* ------------------------------------------------------------------ state */
  var state = {
    model: null,
    source: 'file',
    fileModel: null,
    connectModel: null,
    connectCount: 0,
    followSelection: true,
    onlySelected: false,
    columns: [],
    columnSet: new Set(),
    lengthKey: null,
    weightKey: null,
    lengthUnit: 'mm',
    facets: {},
    facetOrder: [],
    facetExpanded: {},
    conditions: [],
    conditionSeq: 0,
    search: '',
    lengthMin: null,
    lengthMax: null,
    selection: new Set(),
    sort: { key: '名称', dir: 'asc' },
    page: 0,
    pageSize: 200,
    groupBy: ['类型'],
    measures: ['count', 'length', 'weight'],
    exportScope: 'filtered',
    exportWhat: 'both',
    lastFiltered: []
  };

  var BASE_FACETS = ['类别', '类型', '楼层', '材质'];
  var MEASURE_DEFS = {
    count: { label: '数量', unit: '件', digits: 0 },
    length: { label: '总长度', unit: 'm', digits: 2 },
    weight: { label: '总重量', unit: 't', digits: 2 },
    volume: { label: '总体积', unit: 'm³', digits: 3 }
  };

  /* ------------------------------------------------------------------ utils */
  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  var nfCache = {};
  function fmt(value, digits) {
    if (value === null || value === undefined || value === '' || (typeof value === 'number' && !isFinite(value))) return '—';
    var d = digits == null ? 2 : digits;
    var key = 'd' + d;
    if (!nfCache[key]) nfCache[key] = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: d, maximumFractionDigits: d });
    return nfCache[key].format(value);
  }
  function fmtInt(value) { return fmt(value, 0); }

  function toast(message, ms) {
    var el = $('#toast');
    el.textContent = message;
    el.hidden = false;
    clearTimeout(toast._t);
    requestAnimationFrame(function () { el.classList.add('show'); });
    toast._t = setTimeout(function () {
      el.classList.remove('show');
      setTimeout(function () { el.hidden = true; }, 220);
    }, ms || 2400);
  }

  function debounce(fn, wait) {
    var t;
    return function () {
      var args = arguments, self = this;
      clearTimeout(t);
      t = setTimeout(function () { fn.apply(self, args); }, wait);
    };
  }

  function empty(el) { while (el.firstChild) el.removeChild(el.firstChild); }

  function tail(key) {
    if (!key) return '';
    var parts = String(key).split('.');
    return parts.length > 1 ? parts[parts.length - 1] : key;
  }

  function columnLabel(key) {
    if (key === state.lengthKey) return '长度(m)';
    if (key === state.weightKey) return '重量(kg)';
    return tail(key);
  }

  function lengthScale() { return state.lengthUnit === 'm' ? 1 : 1000; }

  function rawLength(row) {
    if (!row) return null;
    var key = state.lengthKey;
    if (key && row.props && typeof row.props[key] === 'number') return row.props[key];
    return row.length;
  }
  function lengthM(row) {
    var raw = rawLength(row);
    return raw == null ? null : raw / lengthScale();
  }

  function displayValue(row, key) {
    if (key === state.lengthKey) {
      var lm = lengthM(row);
      return lm == null ? null : { text: fmt(lm, 2), num: true, raw: lm };
    }
    if (key === state.weightKey) {
      var w = row.weight;
      return w == null ? null : { text: fmt(w, 1), num: true, raw: w };
    }
    var v = row.props ? row.props[key] : undefined;
    if (v === null || v === undefined || v === '') return null;
    if (typeof v === 'boolean') return { text: v ? '是' : '否' };
    if (typeof v === 'number') return { text: fmt(v, Number.isInteger(v) ? 0 : 2), num: true, raw: v };
    return { text: String(v) };
  }

  function sortValue(row, key) {
    if (key === '名称') return row.name || '';
    if (key === '类别') return row.category || '';
    if (key === '类型') return row.typeName || '';
    if (key === '楼层') return row.storey || '';
    if (key === '材质') return row.material || '';
    if (key === state.lengthKey) return lengthM(row);
    var v = row.props ? row.props[key] : null;
    if (typeof v === 'number') return v;
    return v == null ? '' : String(v);
  }

  /* --------------------------------------------------------------- filtering */
  function facetValue(row, key) {
    if (key === '类别') return row.category;
    if (key === '类型') return row.typeName;
    if (key === '楼层') return row.storey;
    if (key === '材质') return row.material;
    var v = row.props ? row.props[key] : null;
    return v == null ? '—' : String(v);
  }

  function conditionMatches(row, condition) {
    var raw = row.props ? row.props[condition.key] : null;
    var text = raw == null ? '' : String(raw);
    var op = condition.op;
    var target = condition.value;

    if (op === 'empty') return text === '' || raw == null;
    if (op === 'notEmpty') return !(text === '' || raw == null);
    if (target === '' || target == null) return true;

    // 长度条件一律按米比较，与界面显示保持一致
    var isLength = condition.key === state.lengthKey && typeof raw === 'number';
    if (isLength) raw = raw / lengthScale();

    if (op === 'contains') return text.toLowerCase().indexOf(String(target).toLowerCase()) !== -1;
    if (op === 'notContains') return text.toLowerCase().indexOf(String(target).toLowerCase()) === -1;
    if (op === 'equals' || op === 'notEquals') {
      var same;
      if (typeof raw === 'number' && !isNaN(Number(target))) same = raw === Number(target);
      else same = text.toLowerCase() === String(target).toLowerCase();
      return op === 'equals' ? same : !same;
    }
    var a = typeof raw === 'number' ? raw : Number(text);
    var b = Number(target);
    if (isNaN(a) || isNaN(b)) return true;
    if (op === 'gt') return a > b;
    if (op === 'gte') return a >= b;
    if (op === 'lt') return a < b;
    if (op === 'lte') return a <= b;
    return true;
  }

  function matches(row, skipFacet) {
    if (state.onlySelected && !state.selection.has(row.id)) return false;

    for (var i = 0; i < state.facetOrder.length; i++) {
      var key = state.facetOrder[i];
      if (key === skipFacet) continue;
      var set = state.facets[key];
      if (set && set.size && !set.has(facetValue(row, key))) return false;
    }

    if (state.lengthMin != null || state.lengthMax != null) {
      var lm = lengthM(row);
      if (lm == null) return false;
      if (state.lengthMin != null && lm < state.lengthMin) return false;
      if (state.lengthMax != null && lm > state.lengthMax) return false;
    }

    for (var c = 0; c < state.conditions.length; c++) {
      if (!conditionMatches(row, state.conditions[c])) return false;
    }

    if (state.search) {
      var q = state.search.toLowerCase();
      var hay = [row.name, row.typeName, row.category, row.storey, row.material, row.guid,
        row.props ? row.props['ObjectType'] : ''].join(' ').toLowerCase();
      if (hay.indexOf(q) === -1) return false;
    }
    return true;
  }

  function filteredRows(skipFacet) {
    if (!state.model) return [];
    return state.model.rows.filter(function (row) { return matches(row, skipFacet); });
  }

  function sortedRows(rows) {
    var key = state.sort.key;
    var dir = state.sort.dir === 'desc' ? -1 : 1;
    var decorated = rows.map(function (row, index) {
      return { row: row, index: index, value: sortValue(row, key) };
    });
    decorated.sort(function (a, b) {
      var av = a.value, bv = b.value;
      if (av == null || av === '') return 1;
      if (bv == null || bv === '') return -1;
      if (typeof av === 'number' && typeof bv === 'number') return (av - bv) * dir || a.index - b.index;
      return String(av).localeCompare(String(bv), 'zh-Hans-CN', { numeric: true }) * dir || a.index - b.index;
    });
    return decorated.map(function (d) { return d.row; });
  }

  /* --------------------------------------------------------------- measures */
  function measureValue(row, id) {
    if (id === 'count') return 1;
    if (id === 'length') return lengthM(row);
    if (id === 'weight') return row.weight == null ? null : row.weight / 1000;
    if (id === 'volume') return row.volume;
    return null;
  }

  function aggregates(rows) {
    var out = { count: rows.length, length: 0, weight: 0, volume: 0, hasLength: 0, hasWeight: 0 };
    rows.forEach(function (row) {
      var lm = lengthM(row);
      if (lm != null) { out.length += lm; out.hasLength++; }
      if (row.weight != null) { out.weight += row.weight / 1000; out.hasWeight++; }
      if (row.volume != null) out.volume += row.volume;
    });
    return out;
  }

  function groupRows(rows) {
    var keys = state.groupBy.length ? state.groupBy : ['类型'];
    var map = new Map();
    rows.forEach(function (row) {
      var parts = keys.map(function (key) { return facetValue(row, key); });
      var id = parts.join('\u0001');
      var bucket = map.get(id);
      if (!bucket) {
        bucket = { id: id, parts: parts, rows: [] };
        map.set(id, bucket);
      }
      bucket.rows.push(row);
    });
    var groups = Array.from(map.values()).map(function (bucket) {
      var agg = aggregates(bucket.rows);
      bucket.agg = agg;
      return bucket;
    });
    var primary = state.measures.indexOf('weight') !== -1 ? 'weight' : (state.measures[0] || 'count');
    groups.sort(function (a, b) {
      var av = a.agg[primary] || 0;
      var bv = b.agg[primary] || 0;
      if (bv !== av) return bv - av;
      return String(a.parts.join(' ')).localeCompare(String(b.parts.join(' ')), 'zh-Hans-CN', { numeric: true });
    });
    return { groups: groups, keys: keys, total: aggregates(rows) };
  }

  /* ----------------------------------------------------------------- render */
  function renderAll() {
    renderFacets();
    renderKpis();
    renderTable();
    renderSummary();
    renderActiveFilters();
    renderExportMeta();
    updateFileMeta();
  }

  function refresh() {
    state.lastFiltered = filteredRows();
    var total = state.lastFiltered.length;
    if (state.page * state.pageSize >= total) state.page = 0;
    renderFacets();
    renderKpis();
    renderTable();
    renderSummary();
    renderActiveFilters();
    renderExportMeta();
  }

  /* facets */
  function renderFacets() {
    var host = $('#facets');
    empty(host);
    if (!state.model) {
      host.innerHTML = '<p class="hint">载入模型后，这里会按类别 / 类型 / 楼层 / 材质列出可选值。</p>';
      return;
    }
    var rows = state.lastFiltered;
    state.facetOrder.forEach(function (key) {
      var pool = filteredRows(key);
      var counts = new Map();
      pool.forEach(function (row) {
        var value = facetValue(row, key);
        counts.set(value, (counts.get(value) || 0) + 1);
      });
      var values = Array.from(counts.entries()).sort(function (a, b) {
        if (b[1] !== a[1]) return b[1] - a[1];
        return String(a[0]).localeCompare(String(b[0]), 'zh-Hans-CN', { numeric: true });
      });
      var selected = state.facets[key] || new Set();
      var limit = state.facetExpanded[key] ? values.length : 8;
      var wrap = document.createElement('div');
      wrap.className = 'facet-group';
      var body = values.slice(0, limit).map(function (entry) {
        var value = entry[0], count = entry[1];
        var active = selected.has(value);
        return '<button class="chip" type="button" data-facet="' + esc(key) + '" data-value="' + esc(value) +
          '" aria-pressed="' + (active ? 'true' : 'false') + '" title="' + esc(value) + '">' +
          '<span class="label">' + esc(value || '(空)') + '</span><span class="n">' + count + '</span></button>';
      }).join('');
      var more = '';
      if (values.length > 8) {
        more = '<div class="facet-more"><button class="link subtle" data-facet-more="' + esc(key) + '">' +
          (state.facetExpanded[key] ? '收起' : '还有 ' + (values.length - 8) + ' 个 …') + '</button></div>';
      }
      wrap.innerHTML =
        '<div class="facet-title"><span>' + esc(tail(key)) + '</span><span class="count">' +
        (selected.size ? '已选 ' + selected.size : values.length + ' 个值') + '</span></div>' +
        '<div class="facet-values">' + body + '</div>' + more;
      host.appendChild(wrap);
    });
  }

  /* kpis */
  function renderKpis() {
    var rows = state.lastFiltered;
    var agg = aggregates(rows);
    var types = new Set(rows.map(function (row) { return row.typeName; })).size;
    var total = state.model ? state.model.rows.length : 0;
    var selectionLength = 0;
    if (state.selection.size) {
      state.model.rows.forEach(function (row) {
        if (state.selection.has(row.id)) {
          var lm = lengthM(row);
          if (lm != null) selectionLength += lm;
        }
      });
    }

    $('#kpiCount').textContent = fmtInt(rows.length);
    $('#kpiCountFoot').textContent = total && rows.length !== total
      ? '已从 ' + fmtInt(total) + ' 个构件中筛选'
      : (total ? '全部构件' : '等待载入模型');

    $('#kpiLength').innerHTML = rows.length ? fmt(agg.length, agg.length >= 100 ? 1 : 2) + '<small>m</small>' : '—';
    $('#kpiLengthFoot').textContent = agg.hasLength
      ? '平均 ' + fmt(agg.length / Math.max(agg.hasLength, 1), 2) + ' m · ' + fmtInt(agg.hasLength) + ' 根有长度'
      : '未找到长度属性';

    $('#kpiWeight').innerHTML = rows.length && agg.hasWeight ? fmt(agg.weight, 2) + '<small>t</small>' : '—';
    $('#kpiWeightFoot').textContent = agg.hasWeight ? '合计 ' + fmt(agg.weight * 1000, 0) + ' kg' : '未找到重量属性';

    $('#kpiTypes').textContent = rows.length ? fmtInt(types) : '—';
    $('#kpiTypesFoot').textContent = state.selection.size
      ? '已选 ' + fmtInt(state.selection.size) + ' 个 · ' + fmt(selectionLength, 2) + ' m'
      : '当前结果中的类型数';
  }

  /* table */
  function renderTable() {
    var head = $('#gridHead');
    var body = $('#gridBody');
    var rows = state.lastFiltered;
    var sorted = sortedRows(rows);
    var pages = Math.max(1, Math.ceil(sorted.length / state.pageSize));
    if (state.page >= pages) state.page = pages - 1;
    var start = state.page * state.pageSize;
    var pageRows = sorted.slice(start, start + state.pageSize);

    $('#resultCount').textContent = rows.length ? '共 ' + fmtInt(rows.length) + ' 个构件' : '';
    $('#pageInfo').textContent = (state.page + 1) + ' / ' + pages;
    $('#btnPrev').disabled = state.page === 0;
    $('#btnNext').disabled = state.page >= pages - 1;
    $('#footRange').textContent = sorted.length
      ? '显示 ' + fmtInt(start + 1) + '–' + fmtInt(start + pageRows.length) + '，共 ' + fmtInt(sorted.length) + ' 行'
      : '0 行';

    var cols = state.columns;
    var headHtml = '<tr><th class="check"><input type="checkbox" id="checkPage" aria-label="全选本页"></th>';
    cols.forEach(function (key) {
      var sortedHere = state.sort.key === key;
      var arrow = sortedHere ? (state.sort.dir === 'asc' ? '↑' : '↓') : '';
      headHtml += '<th class="sortable' + (sortedHere ? ' sorted' : '') + '" data-sort="' + esc(key) + '" title="' +
        esc(key) + '">' + esc(columnLabel(key)) + '<span class="sort">' + arrow + '</span></th>';
    });
    headHtml += '</tr>';
    head.innerHTML = headHtml;

    if (!pageRows.length) {
      body.innerHTML = '';
      showEmpty(rows.length === 0 && state.model ? 'no-match' : 'no-model');
      return;
    }
    hideEmpty();

    var html = pageRows.map(function (row) {
      var selected = state.selection.has(row.id);
      var cells = '<td class="check"><input type="checkbox" data-row="' + row.id + '"' + (selected ? ' checked' : '') + '></td>';
      cols.forEach(function (key) {
        var dv = displayValue(row, key);
        var cls = dv && dv.num ? 'num' : '';
        var text = dv ? dv.text : '—';
        var title = dv && dv.text ? dv.text : '';
        cells += '<td class="' + cls + (dv ? '' : ' muted') + '" title="' + esc(title) + '">' + esc(text) + '</td>';
      });
      return '<tr data-id="' + row.id + '" class="' + (selected ? 'selected' : '') + '">' + cells + '</tr>';
    }).join('');
    body.innerHTML = html;

    var pageSelected = pageRows.every(function (row) { return state.selection.has(row.id); });
    var check = $('#checkPage');
    if (check) {
      check.checked = pageSelected && pageRows.length > 0;
      check.indeterminate = !pageSelected && pageRows.some(function (row) { return state.selection.has(row.id); });
    }
    $('#btnClearSelection').hidden = state.selection.size === 0;
    $('#btnClearSelection').textContent = '清空选择（' + state.selection.size + '）';
  }

  function showEmpty(kind) {
    var el = $('#emptyState');
    el.classList.add('show');
    if (kind === 'no-match') {
      el.innerHTML =
        '<div class="empty-art">' +
        '<svg viewBox="0 0 120 90"><rect x="18" y="16" width="84" height="58" rx="6" fill="#fff" stroke="#D6DEE9"/><path d="M18 30h84" stroke="#D6DEE9"/>' +
        '<circle cx="52" cy="52" r="13" fill="none" stroke="#C7D2E2" stroke-width="3"/><path d="m62 62 9 9" stroke="#C7D2E2" stroke-width="3" stroke-linecap="round"/></svg>' +
        '</div><h3>没有符合筛选条件的构件</h3><p>放宽条件或清除筛选后再试。</p>' +
        '<button class="btn primary sm" id="btnEmptyReset">清除全部筛选</button>';
      $('#btnEmptyReset').addEventListener('click', resetFilters);
    } else {
      el.innerHTML =
        '<div class="empty-art">' +
        '<svg viewBox="0 0 120 90"><rect x="18" y="16" width="84" height="58" rx="6" fill="#fff" stroke="#D6DEE9"/><path d="M18 30h84" stroke="#D6DEE9"/>' +
        '<rect x="28" y="40" width="40" height="5" rx="2.5" fill="#E3E9F2"/><rect x="28" y="52" width="58" height="5" rx="2.5" fill="#EDF1F7"/><rect x="28" y="64" width="30" height="5" rx="2.5" fill="#EDF1F7"/>' +
        '<circle cx="27" cy="23" r="2.4" fill="#C7D2E2"/><circle cx="35" cy="23" r="2.4" fill="#C7D2E2"/></svg>' +
        '</div><h3>还没有可汇总的构件</h3><p>把 IFC 文件拖到左侧，或先载入演示模型看看效果。</p>' +
        '<button class="btn primary sm" id="btnEmptyDemo">载入演示模型</button>';
      $('#btnEmptyDemo').addEventListener('click', loadDemo);
    }
  }
  function hideEmpty() { $('#emptyState').classList.remove('show'); }

  /* 选择状态：只改当前页的 DOM，不整表重绘，避免丢滚动位置与点击目标 */
  function updateSelectionVisuals() {
    var rows = $$('#gridBody tr[data-id]');
    var selectedOnPage = 0;
    rows.forEach(function (tr) {
      var id = tr.dataset.id;
      var on = state.selection.has(id);
      if (on) selectedOnPage++;
      tr.classList.toggle('selected', on);
      var box = tr.querySelector('input[data-row]');
      if (box) box.checked = on;
    });
    var check = $('#checkPage');
    if (check) {
      check.checked = rows.length > 0 && selectedOnPage === rows.length;
      check.indeterminate = selectedOnPage > 0 && selectedOnPage < rows.length;
    }
    var clear = $('#btnClearSelection');
    clear.hidden = state.selection.size === 0;
    clear.textContent = '清空选择（' + state.selection.size + '）';

    if (state.onlySelected && !state.selection.size) state.onlySelected = false;
    var only = $('#btnOnlySelected');
    if (only) {
      only.setAttribute('aria-pressed', state.onlySelected ? 'true' : 'false');
      only.textContent = state.onlySelected ? '只看已选（' + state.selection.size + '）' : '只看已选';
    }

    renderKpis();
    renderExportMeta();
    if (state.onlySelected) refresh();
  }

  /* summary */
  function renderSummary() {
    var rows = state.lastFiltered;
    var result = groupRows(rows);
    var table = $('#sumTable');

    var groupChips = $('#groupChips');
    var groupOptions = groupCandidates();
    groupChips.innerHTML = groupOptions.map(function (key) {
      var active = state.groupBy.indexOf(key) !== -1;
      return '<button class="chip" type="button" data-group="' + esc(key) + '" aria-pressed="' + active + '">' +
        '<span class="label">' + esc(tail(key)) + '</span></button>';
    }).join('');

    var measureChips = $('#measureChips');
    measureChips.innerHTML = state.measures.map(function (id) {
      var def = MEASURE_DEFS[id];
      return '<button class="chip" type="button" data-measure="' + id + '" aria-pressed="true">' +
        '<span class="label">' + def.label + '</span><span class="n">' + def.unit + '</span></button>';
    }).join('') + Object.keys(MEASURE_DEFS).filter(function (id) {
      return state.measures.indexOf(id) === -1;
    }).map(function (id) {
      var def = MEASURE_DEFS[id];
      return '<button class="chip" type="button" data-measure="' + id + '" aria-pressed="false">' +
        '<span class="label">' + def.label + '</span><span class="n">' + def.unit + '</span></button>';
    }).join('');

    $('#summaryBadge').textContent = '按 ' + result.keys.map(tail).join(' + ');

    var measures = state.measures;
    var shareBase = measures.indexOf('length') !== -1 ? result.total.length : result.total.count;

    var head = '<thead><tr>';
    result.keys.forEach(function (key) { head += '<th>' + esc(tail(key)) + '</th>'; });
    measures.forEach(function (id) { head += '<th class="num">' + MEASURE_DEFS[id].label + '(' + MEASURE_DEFS[id].unit + ')</th>'; });
    head += '<th class="num">占比</th></tr></thead>';

    var body = '<tbody>';
    if (!result.groups.length) {
      body += '<tr><td colspan="' + (result.keys.length + measures.length + 1) + '" class="muted">暂无数据</td></tr>';
    }
    state.summaryGroups = result.groups;
    result.groups.forEach(function (group, groupIndex) {
      body += '<tr class="drill" data-drill="' + groupIndex + '">';
      group.parts.forEach(function (part) { body += '<td class="key" title="' + esc(part) + '">' + esc(part || '—') + '</td>'; });
      measures.forEach(function (id) {
        body += '<td class="num">' + fmt(group.agg[id] || 0, MEASURE_DEFS[id].digits) + '</td>';
      });
      var base = measures.indexOf('length') !== -1 ? group.agg.length : group.agg.count;
      var share = shareBase ? (base / shareBase) * 100 : 0;
      body += '<td class="num share">' + fmt(share, 1) + '%</td></tr>';
    });
    body += '</tbody>';

    var foot = '<tfoot><tr class="total"><td>合计</td>';
    if (result.keys.length > 1) {
      for (var i = 1; i < result.keys.length; i++) foot += '<td></td>';
    }
    measures.forEach(function (id) { foot += '<td class="num">' + fmt(result.total[id] || 0, MEASURE_DEFS[id].digits) + '</td>'; });
    foot += '<td class="num">100%</td></tr></tfoot>';

    table.innerHTML = head + body + foot;
  }

  function groupCandidates() {
    if (!state.model) return ['类型'];
    var keys = ['类型'];
    ['类别', '楼层', '材质'].forEach(function (key) {
      if (state.model.rows.some(function (row) { return facetValue(row, key); })) keys.push(key);
    });
    (state.model.groupExtras || []).forEach(function (key) {
      if (keys.indexOf(key) === -1) keys.push(key);
    });
    return keys;
  }

  /* active filters */
  function renderActiveFilters() {
    var host = $('#activeFilters');
    var chips = [];
    state.facetOrder.forEach(function (key) {
      var set = state.facets[key];
      if (!set || !set.size) return;
      set.forEach(function (value) {
        chips.push(
          '<span class="active-filter"><b>' + esc(tail(key)) + '</b> ' + esc(value || '(空)') +
          '<button data-clear-facet="' + esc(key) + '" data-value="' + esc(value) + '" title="移除">✕</button></span>'
        );
      });
    });
    if (state.lengthMin != null || state.lengthMax != null) {
      var label = '长度 ';
      label += state.lengthMin != null ? '≥ ' + fmt(state.lengthMin, 2) : '';
      if (state.lengthMin != null && state.lengthMax != null) label += ' 且 ';
      label += state.lengthMax != null ? '≤ ' + fmt(state.lengthMax, 2) : '';
      chips.push('<span class="active-filter"><b>' + esc(label) + ' m</b><button data-clear="length" title="移除">✕</button></span>');
    }
    state.conditions.forEach(function (condition) {
      if (!condition.value && condition.op !== 'empty' && condition.op !== 'notEmpty') return;
      var opLabel = OP_LABELS[condition.op] || condition.op;
      chips.push(
        '<span class="active-filter"><b>' + esc(tail(condition.key)) + '</b> ' + esc(opLabel) + ' ' + esc(condition.value || '') +
        '<button data-clear-cond="' + condition.id + '" title="移除">✕</button></span>'
      );
    });
    if (state.search) {
      chips.push('<span class="active-filter"><b>搜索</b> ' + esc(state.search) + '<button data-clear="search" title="移除">✕</button></span>');
    }
    host.innerHTML = chips.join('');
    host.hidden = chips.length === 0;

    $('#btnClearSelection').hidden = state.selection.size === 0;
  }

  /* export meta */
  function renderExportMeta() {
    var rows = exportRows();
    var what = state.exportWhat;
    var sheets = what === 'both' ? 3 : (what === 'summary' ? 1 : 1);
    $('#exportMeta').innerHTML =
      '将导出 <b>' + fmtInt(rows.length) + '</b> 个构件 · ' + sheets + ' 个工作表<br>' +
      '长度按 m 汇总（原始单位 ' + state.lengthUnit + '），重量按 Qto NetWeight 折合 t';
  }

  /* ---------------------------------------------------------------- loading */
  function showOverlay(title, sub) {
    $('#overlayTitle').textContent = title || '正在解析模型…';
    $('#overlaySub').textContent = sub || '读取 IFC 实体与属性集';
    $('#progressBar').style.width = '4%';
    $('#overlay').hidden = false;
  }
  function overlayProgress(p, label) {
    $('#progressBar').style.width = Math.max(4, Math.min(100, Math.round(p * 100))) + '%';
    if (label) $('#overlaySub').textContent = label;
  }
  function hideOverlay() { $('#overlay').hidden = true; }

  function readFile(file) {
    if (!/\.ifc$/i.test(file.name)) {
      toast('请选择 .ifc 文件（IFC2x3 或 IFC4）');
      return;
    }
    showOverlay('正在读取文件…', file.name);
    var reader = new FileReader();
    reader.onload = function () {
      var buffer = reader.result;
      var text = decodeIfc(buffer);
      parseText(text, file.name);
    };
    reader.onerror = function () {
      hideOverlay();
      toast('文件读取失败，请重试');
    };
    reader.readAsArrayBuffer(file);
  }

  function decodeIfc(buffer) {
    var bytes = new Uint8Array(buffer);
    var utf8 = '';
    try {
      utf8 = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    } catch (e) {
      utf8 = new TextDecoder().decode(bytes);
    }
    var bad = (utf8.match(/\uFFFD/g) || []).length;
    if (bad / Math.max(utf8.length, 1) > 0.002) {
      try {
        var gbk = new TextDecoder('gbk', { fatal: false }).decode(bytes);
        var badGbk = (gbk.match(/\uFFFD/g) || []).length;
        if (badGbk < bad) return gbk;
      } catch (e2) { /* gbk unsupported: keep utf-8 */ }
    }
    return utf8;
  }

  async function parseText(text, fileName) {
    showOverlay('正在解析模型…', '扫描 ' + fileName);
    try {
      var model = await IfcLite.parse(text, {
        fileName: fileName,
        onProgress: function (p, label) { overlayProgress(p, label); }
      });
      hideOverlay();
      applyModel(model);
      toast('已载入 ' + fmtInt(model.rows.length) + ' 个构件 · ' + fmtInt(model.keys.length) + ' 个属性');
    } catch (error) {
      hideOverlay();
      console.error(error);
      toast('解析失败：' + (error && error.message ? error.message : '文件格式不受支持'), 4200);
    }
  }

  function loadDemo() {
    if (window.DEMO_IFC) {
      parseText(window.DEMO_IFC, '演示项目-钢结构框架.ifc');
    } else {
      fetch('samples/演示项目-钢结构框架.ifc')
        .then(function (response) { return response.text(); })
        .then(function (text) { parseText(text, '演示项目-钢结构框架.ifc'); })
        .catch(function () { toast('演示模型不可用，请直接拖入 IFC 文件'); });
    }
  }

  /* 分面要求"值少而多"，列则不同：小批量时单值属性也可能正是要看的信息 */
  function detectColumnExtras(model) {
    var total = model.rows.length || 1;
    var typeValues = new Set(model.rows.map(function (row) { return String(row.typeName || ''); }));
    var out = [];
    model.keys.forEach(function (meta) {
      if (out.length >= 2) return;
      if (meta.numeric || meta.source !== '属性集') return;
      if (BASE_FACETS.indexOf(meta.key) !== -1) return;
      if (meta.count < total * 0.6) return;
      var values = new Set();
      var duplicateOfType = true;
      var booleanOnly = true;
      model.rows.forEach(function (row) {
        var value = row.props[meta.key];
        if (value === null || value === undefined || value === '') return;
        var text = String(value);
        values.add(text);
        if (!typeValues.has(text)) duplicateOfType = false;
        if (text !== 'true' && text !== 'false' && text !== '是' && text !== '否') booleanOnly = false;
      });
      if (!values.size || duplicateOfType || booleanOnly) return;
      out.push(meta.key);
    });
    return out;
  }

  function defaultColumns(model) {
    model = model || state.model;
    var extras = (model.groupExtras || []).slice();
    if (extras.length < 2) {
      detectColumnExtras(model).forEach(function (key) {
        if (extras.length < 2 && extras.indexOf(key) === -1) extras.push(key);
      });
    }
    var defaults = ['名称', '类别', '类型', '楼层', '材质'];
    if (state.lengthKey) defaults.push(state.lengthKey);
    if (state.weightKey) defaults.push(state.weightKey);
    extras.slice(0, 2).forEach(function (key) {
      if (defaults.indexOf(key) === -1) defaults.push(key);
    });
    return defaults.filter(function (key) {
      return model.keys.some(function (meta) { return meta.key === key; });
    });
  }

  /* 切换数据集：文件 / Connect 选择。同源刷新时保留列设置。 */
  function setDataset(model, source, options) {
    options = options || {};
    var sameSource = state.source === source && !!state.model;
    state.model = model;
    state.source = source;

    state.selection = new Set();
    state.onlySelected = false;
    state.conditions = [];
    state.search = '';
    state.lengthMin = null;
    state.lengthMax = null;
    state.page = 0;
    $('#search').value = '';
    $('#lenMin').value = '';
    $('#lenMax').value = '';

    state.lengthUnit = model.lengthUnit === 'm' ? 'm' : 'mm';
    state.lengthKey = model.lengthKey || null;
    state.weightKey = findKey(/^(netweight|grossweight|weight|重量|净重)$/i, true);

    if (!model.groupExtras) model.groupExtras = detectFacetExtras();
    state.facetOrder = BASE_FACETS.filter(function (key) {
      return model.rows.some(function (row) { return facetValue(row, key); });
    }).concat(model.groupExtras);
    state.facets = {};
    state.facetOrder.forEach(function (key) { state.facets[key] = new Set(); });
    state.facetExpanded = {};

    if (sameSource && !options.resetColumns && state.columns.length) {
      var kept = state.columns.filter(function (key) {
        return model.keys.some(function (meta) { return meta.key === key; });
      });
      if (state.lengthKey && kept.indexOf(state.lengthKey) === -1) kept.push(state.lengthKey);
      if (state.weightKey && kept.indexOf(state.weightKey) === -1) kept.push(state.weightKey);
      setColumns(kept.length ? kept : defaultColumns(model));
    } else {
      setColumns(defaultColumns(model));
    }

    state.groupBy = ['类型'].filter(function (key) {
      return model.rows.some(function (row) { return facetValue(row, key); });
    });
    if (!state.groupBy.length) state.groupBy = ['类别'];

    state.sort = { key: state.columns.indexOf('名称') !== -1 ? '名称' : state.columns[0], dir: 'asc' };
    state.lastFiltered = filteredRows();
    renderConditions();
    renderAll();
    updateSourceBanner();
  }

  function applyModel(model, options) {
    state.fileModel = model;
    $('#filePill').hidden = false;
    $('#fileName').textContent = model.fileName || '未命名.ifc';
    $('#exportName').value = (model.projectName || '构件汇总').replace(/[\\/:*?"<>|]/g, '').slice(0, 40);
    setDataset(model, 'file', options);
  }

  /* -------------------------------------------------- Connect 选择 → 数据集 */
  function toNumber(value) {
    if (typeof value === 'number') return value;
    if (typeof value === 'string' && /^-?\d+(\.\d+)?([eE][-+]?\d+)?$/.test(value.trim())) return Number(value.trim());
    return value;
  }

  var CONNECT_NAME = /^(name|名称|objectname|构件名称)$/i;
  var CONNECT_TYPE = /^(type|类型|objecttype|构件类型|profile|规格|section)$/i;
  var CONNECT_LEVEL = /^(level|楼层|storey|story|buildingstorey|ifcbuildingstorey|标高)$/i;
  var CONNECT_MATERIAL = /^(material|材质|ifcmaterial)$/i;
  var CONNECT_CODE = /(构件编号|编号|mark|tag|elementid|构件id)/i;

  function connectObjectsToRows(objects) {
    var rows = [];
    (objects || []).forEach(function (object, index) {
      var className = object.className || '';
      var upper = className.toUpperCase();
      var category = IfcLite.CATEGORY_ZH[upper] || className.replace(/^IFC/i, '') || '构件';
      var name = object.name || '';
      var objectType = object.objectType || '';
      var props = { '名称': name, '类别': category, 'ObjectType': objectType };
      var typeName = '';
      var storey = '';
      var material = '';
      var guid = '';

      (object.psets || []).forEach(function (set) {
        var setName = set.name || '属性';
        (set.properties || []).forEach(function (property) {
          if (!property || property.name == null) return;
          var key = setName + '.' + property.name;
          var value = toNumber(property.value);
          if (props[key] === undefined) props[key] = value;

          if (!guid && /globalid|globallyuniqueid/i.test(property.name)) guid = String(value || '');
          if (!typeName && CONNECT_TYPE.test(property.name) && typeof value === 'string' && value.length <= 80) typeName = value;
          if (!storey && CONNECT_LEVEL.test(property.name) && typeof value === 'string') storey = value;
          if (!material && CONNECT_MATERIAL.test(property.name) && typeof value === 'string') material = value;
          if (!name && CONNECT_CODE.test(property.name) && value != null) name = String(value);
        });
      });

      if (!name) {
        var display = object.runtimeId != null ? object.runtimeId : index + 1;
        name = '对象 ' + display;
      }
      if (guid) props['GlobalId'] = guid;
      props['名称'] = name;
      if (!typeName) typeName = objectType || category;
      props['类型'] = typeName;
      props['楼层'] = storey;
      props['材质'] = material;

      rows.push({
        id: String(object.modelId || 'model') + '#' + String(object.runtimeId),
        guid: guid,
        entityType: className,
        name: name,
        category: category,
        typeName: typeName,
        storey: storey,
        material: material,
        props: props
      });
    });
    return rows;
  }

  function applyConnectSelection(objects) {
    var rows = connectObjectsToRows(objects);
    if (!rows.length) {
      toast('Connect 视口里没有选中任何构件');
      return;
    }
    var summary = IfcLite.summarizeRows(rows);
    var project = (window.TCBridge && TCBridge.getProject && TCBridge.getProject()) || null;
    var model = {
      fileName: 'Connect 当前选择',
      schema: 'Trimble Connect',
      projectName: (project && project.name) || 'Trimble Connect',
      rows: rows,
      keys: summary.keys,
      lengthKey: summary.lengthKey,
      lengthUnit: summary.lengthUnit,
      typeNames: summary.typeNames,
      storeyNames: summary.storeyNames,
      materialNames: summary.materialNames,
      stats: { entityCount: rows.length, elementCount: rows.length, elapsed: 0 }
    };
    state.connectModel = model;
    var keepView = state.source === 'connect';
    setDataset(model, 'connect', { resetColumns: !keepView });
    $('#fileName').textContent = 'Connect 选择 · ' + fmtInt(rows.length) + ' 个';
    $('#exportName').value = ((model.projectName || 'Connect') + '-选择汇总').replace(/[\\/:*?"<>|]/g, '').slice(0, 40);
    toast('已读取 Connect 选择：' + fmtInt(rows.length) + ' 个构件');
  }

  var selectionTimer = null;
  var selectionLoading = false;

  async function pullConnectSelection() {
    if (!window.TCBridge || typeof TCBridge.readSelection !== 'function') {
      toast('当前不在 Trimble Connect 中，无法读取视口选择');
      return;
    }
    if (selectionLoading) return;
    selectionLoading = true;
    var button = $('#btnConnect');
    button.disabled = true;
    try {
      var objects = await TCBridge.readSelection();
      updateConnectBadge(objects.length);
      if (!objects.length) {
        toast('Connect 视口里没有选中构件，请先在 3D 视图里点选');
        return;
      }
      applyConnectSelection(objects);
    } catch (error) {
      console.error(error);
      toast('读取 Connect 选择失败：' + (error && error.message ? error.message : '未知错误'), 4200);
    } finally {
      selectionLoading = false;
      button.disabled = false;
    }
  }

  function updateConnectBadge(count) {
    state.connectCount = count;
    var badge = $('#connectCount');
    if (!badge) return;
    badge.textContent = fmtInt(count);
    badge.dataset.zero = count ? 'false' : 'true';
    var button = $('#btnConnect');
    if (button) button.title = count ? '读取 Connect 视口里选中的 ' + count + ' 个构件' : 'Connect 视口当前没有选中构件';
  }

  function updateSourceBanner() {
    var banner = $('#sourceBanner');
    if (!banner) return;
    var isConnect = state.source === 'connect';
    banner.hidden = !isConnect;
    $('#btnConnect').dataset.active = isConnect ? 'true' : 'false';
    if (!isConnect) return;
    var text = '来自 Trimble Connect 当前选择 · ' + fmtInt(state.model.rows.length) + ' 个构件';
    if (state.connectCount && state.connectCount !== state.model.rows.length) {
      text += '（视口已选 ' + fmtInt(state.connectCount) + '）';
    }
    $('#sourceText').textContent = text;
    $('#followToggle').checked = state.followSelection;
    $('#btnBackToFile').hidden = !state.fileModel;
  }

  function backToFile() {
    if (!state.fileModel) {
      toast('还没有载入 IFC 文件');
      return;
    }
    applyModel(state.fileModel, { resetColumns: true });
    toast('已返回 IFC 文件');
  }

  function findKey(regex, numericOnly) {
    if (!state.model) return null;
    var best = null;
    var bestCount = 0;
    state.model.keys.forEach(function (meta) {
      if (numericOnly && !meta.numeric) return;
      if (!regex.test(tail(meta.key))) return;
      if (meta.count > bestCount) { bestCount = meta.count; best = meta.key; }
    });
    return best;
  }

  function detectFacetExtras() {
    var total = state.model.rows.length || 1;
    var extras = [];
    var blocklist = ['ObjectType', 'GlobalId', '名称', 'Name'];
    state.model.keys.forEach(function (meta) {
      if (meta.numeric) return;
      if (BASE_FACETS.indexOf(meta.key) !== -1) return;
      if (blocklist.indexOf(meta.key) !== -1 || blocklist.indexOf(tail(meta.key)) !== -1) return;
      if (meta.count < total * 0.6) return;
      // 只在 pset 上找，且取值要"少而短"，才值得当分面
      var values = new Set();
      var key = meta.key;
      state.model.rows.forEach(function (row) {
        var v = row.props[key];
        if (v != null && String(v).length <= 14) values.add(String(v));
      });
      if (values.size >= 2 && values.size <= 10) extras.push(key);
    });
    return extras.slice(0, 2);
  }

  function setColumns(keys) {
    state.columns = keys.slice();
    state.columnSet = new Set(keys);
  }

  /* --------------------------------------------------------------- meta card */
  function updateFileMeta() {
    var card = $('#metaCard');
    if (!state.model) { card.hidden = true; return; }
    card.hidden = false;
    var model = state.model;
    var isConnect = state.source === 'connect';
    $('#metaName').textContent = isConnect ? 'Connect 当前选择' : (model.projectName || model.fileName);
    $('#metaSub').textContent = isConnect
      ? 'Trimble Connect · ' + fmtInt(model.rows.length) + ' 个对象'
      : model.schema + ' · ' + (model.fileName || '') + ' · ' + model.stats.elapsed + ' ms';
    $('#metaElements').textContent = fmtInt(model.rows.length);
    $('#metaKeys').textContent = fmtInt(model.keys.length);
    $('#metaStoreys').textContent = fmtInt(model.storeyNames.length);
    $('#metaTypes').textContent = fmtInt(model.typeNames.length);
  }

  /* -------------------------------------------------------------- conditions */
  var OP_LABELS = {
    contains: '包含', notContains: '不包含', equals: '等于', notEquals: '不等于',
    gt: '大于', gte: '大于等于', lt: '小于', lte: '小于等于', empty: '为空', notEmpty: '不为空'
  };
  var OPS = Object.keys(OP_LABELS);

  function conditionGroup() {
    return $('#conditionList');
  }

  function renderConditions() {
    var host = conditionGroup();
    if (!state.conditions.length) {
      host.innerHTML = '<p class="hint">可按任意属性（含自定义 Pset）做条件筛选，例如「施工区域 = A区」。</p>';
      return;
    }
    host.innerHTML = state.conditions.map(function (condition) {
      var keyOptions = state.model ? state.model.keys.map(function (meta) {
        return '<option value="' + esc(meta.key) + '"' + (meta.key === condition.key ? ' selected' : '') + '>' +
          esc(meta.key) + '</option>';
      }).join('') : '';
      var opOptions = OPS.map(function (op) {
        return '<option value="' + op + '"' + (op === condition.op ? ' selected' : '') + '>' + OP_LABELS[op] + '</option>';
      }).join('');
      var suggestions = state.model ? distinctValues(condition.key).slice(0, 40) : [];
      var datalistId = 'dl-' + condition.id;
      var needsValue = condition.op !== 'empty' && condition.op !== 'notEmpty';
      return '<div class="cond" data-cond="' + condition.id + '">' +
        '<button class="del" data-del-cond="' + condition.id + '" title="删除">✕</button>' +
        '<div class="cond-row">' +
        '<select class="cond-key" data-cond-key="' + condition.id + '">' + keyOptions + '</select>' +
        '<select class="cond-op" data-cond-op="' + condition.id + '">' + opOptions + '</select>' +
        '</div>' +
        (needsValue ? '<div class="cond-row"><input class="cond-val" list="' + datalistId + '" data-cond-val="' + condition.id +
          '" value="' + esc(condition.value) + '" placeholder="值"><datalist id="' + datalistId + '">' +
          suggestions.map(function (value) { return '<option value="' + esc(value) + '">'; }).join('') +
          '</datalist></div>' : '<div class="cond-hint">无需填写值</div>') +
        '</div>';
    }).join('');
  }

  function distinctValues(key) {
    if (!state.model) return [];
    var seen = new Set();
    var out = [];
    state.model.rows.forEach(function (row) {
      var v = row.props[key];
      if (v == null || v === '') return;
      var text = String(v);
      if (!seen.has(text)) { seen.add(text); out.push(text); }
    });
    return out;
  }

  function addCondition(preset) {
    if (!state.model) { toast('请先载入模型'); return; }
    var condition = {
      id: ++state.conditionSeq,
      key: (preset && preset.key) || '类型',
      op: 'contains',
      value: (preset && preset.value) || ''
    };
    state.conditions.push(condition);
    renderConditions();
    refresh();
  }

  /* --------------------------------------------------------------- drilldown */
  function drillDown(parts) {
    var keys = state.groupBy;
    keys.forEach(function (key, index) {
      var value = parts[index];
      if (value === '—') return;
      if (state.facets[key]) {
        state.facets[key] = new Set([value]);
      } else {
        state.conditions.push({ id: ++state.conditionSeq, key: key, op: 'equals', value: value });
      }
    });
    renderConditions();
    refresh();
    toast('已下钻：' + parts.filter(Boolean).join(' · '));
  }

  /* ------------------------------------------------------------------ reset */
  function resetFilters() {
    state.facetOrder.forEach(function (key) { state.facets[key] = new Set(); });
    state.conditions = [];
    state.search = '';
    state.lengthMin = null;
    state.lengthMax = null;
    state.onlySelected = false;
    state.page = 0;
    $('#search').value = '';
    $('#lenMin').value = '';
    $('#lenMax').value = '';
    renderConditions();
    refresh();
    updateSelectionVisuals();
  }

  /* ----------------------------------------------------------------- export */
  function exportRows() {
    if (!state.model) return [];
    if (state.exportScope === 'selected') {
      return state.model.rows.filter(function (row) { return state.selection.has(row.id); });
    }
    return state.lastFiltered;
  }

  function filterDescription() {
    var parts = [];
    state.facetOrder.forEach(function (key) {
      var set = state.facets[key];
      if (set && set.size) parts.push(tail(key) + ' = ' + Array.from(set).join(' / '));
    });
    state.conditions.forEach(function (condition) {
      if (!condition.value && condition.op !== 'empty' && condition.op !== 'notEmpty') return;
      parts.push(tail(condition.key) + ' ' + OP_LABELS[condition.op] + ' ' + condition.value);
    });
    if (state.lengthMin != null || state.lengthMax != null) {
      parts.push('长度 ' + (state.lengthMin != null ? '≥ ' + fmt(state.lengthMin, 2) : '') +
        (state.lengthMax != null ? ' ≤ ' + fmt(state.lengthMax, 2) : '') + ' m');
    }
    if (state.search) parts.push('搜索「' + state.search + '」');
    return parts.length ? parts.join('；') : '无（全部构件）';
  }

  function detailHeader() {
    return ['序号'].concat(state.columns.map(columnLabel));
  }

  function detailRow(row, index) {
    var out = [index + 1];
    state.columns.forEach(function (key) {
      var dv = displayValue(row, key);
      if (!dv) { out.push(''); return; }
      if (key === state.lengthKey) { out.push(lengthM(row)); return; }
      if (key === state.weightKey) { out.push(row.weight); return; }
      var raw = row.props[key];
      if (typeof raw === 'boolean') { out.push(raw ? '是' : '否'); return; }
      out.push(raw == null ? '' : raw);
    });
    return out;
  }

  function summarySheetRows(rows) {
    var result = groupRows(rows);
    var widths = result.keys.map(function () { return 22; });
    state.measures.forEach(function () { widths.push(13); });
    widths.push(9);

    var header = result.keys.map(function (key) { return { v: tail(key), s: 1 }; });
    state.measures.forEach(function (id) {
      header.push({ v: MEASURE_DEFS[id].label + '(' + MEASURE_DEFS[id].unit + ')', s: 1 });
    });
    header.push({ v: '占比', s: 1 });

    var rowsOut = [];
    rowsOut.push([{ v: (state.model.projectName || '构件汇总'), s: 7 }]);
    rowsOut.push([
      { v: '数据文件', s: 8 }, { v: state.model.fileName || '', s: 8 },
      { v: '模型格式', s: 8 }, { v: state.model.schema, s: 8 }
    ]);
    rowsOut.push([
      { v: '筛选条件', s: 8 }, { v: filterDescription(), s: 8 },
      { v: '导出时间', s: 8 }, { v: new Date().toLocaleString('zh-CN'), s: 8 }
    ]);
    rowsOut.push([{ v: '范围', s: 8 }, { v: (state.exportScope === 'selected' ? '已选构件' : '当前筛选结果'), s: 8 },
      { v: '构件数', s: 8 }, { v: rows.length, s: 8 }]);
    rowsOut.push([]);
    var headerIndex = rowsOut.length;
    rowsOut.push(header);

    var shareBase = state.measures.indexOf('length') !== -1 ? result.total.length : result.total.count;
    result.groups.forEach(function (group) {
      var line = group.parts.map(function (part) { return part; });
      state.measures.forEach(function (id) { line.push(Number((group.agg[id] || 0).toFixed(4))); });
      var base = state.measures.indexOf('length') !== -1 ? group.agg.length : group.agg.count;
      line.push(Number(((shareBase ? base / shareBase : 0) * 100).toFixed(2)));
      rowsOut.push(line);
    });
    var totalLine = ['合计'];
    for (var i = 1; i < result.keys.length; i++) totalLine.push('');
    state.measures.forEach(function (id) { totalLine.push(Number((result.total[id] || 0).toFixed(4))); });
    totalLine.push(100);
    rowsOut.push(totalLine);

    return {
      name: '汇总',
      columns: widths,
      rows: rowsOut,
      headerRows: 0,
      freezeRows: headerIndex + 1,
      totalRows: [rowsOut.length - 1],
      autoFilter: false
    };
  }

  function detailSheet(rows) {
    var widths = [6].concat(state.columns.map(function (key) {
      if (key === '名称') return 18;
      if (key === '类型') return 20;
      if (key === state.lengthKey || key === state.weightKey) return 12;
      return 16;
    }));
    var body = [detailHeader()];
    rows.forEach(function (row, index) { body.push(detailRow(row, index)); });
    return {
      name: '构件明细',
      columns: widths,
      rows: body,
      headerRows: 1,
      freezeRows: 1,
      autoFilter: true
    };
  }

  function infoSheet(rows) {
    var result = groupRows(rows);
    var lines = [
      [{ v: '筛选与导出说明', s: 7 }],
      [],
      [{ v: '数据文件', s: 5 }, { v: state.model.fileName || '', s: 2 }],
      [{ v: '数据来源', s: 5 }, { v: state.source === 'connect' ? 'Trimble Connect 当前选择' : 'IFC 文件', s: 2 }],
      [{ v: '项目名称', s: 5 }, { v: state.model.projectName || '', s: 2 }],
      [{ v: '模型格式', s: 5 }, { v: state.model.schema, s: 2 }],
      [{ v: '构件总数', s: 5 }, { v: state.model.rows.length, s: 2 }],
      [{ v: '本次导出', s: 5 }, { v: rows.length, s: 2 }],
      [{ v: '导出范围', s: 5 }, { v: state.exportScope === 'selected' ? '已选构件' : '当前筛选结果', s: 2 }],
      [{ v: '筛选条件', s: 5 }, { v: filterDescription(), s: 2 }],
      [{ v: '分组字段', s: 5 }, { v: result.keys.map(tail).join(' + '), s: 2 }],
      [{ v: '长度字段', s: 5 }, { v: state.lengthKey ? state.lengthKey + '（' + state.lengthUnit + '，显示为 m）' : '未识别', s: 2 }],
      [{ v: '重量字段', s: 5 }, { v: state.weightKey || '未识别', s: 2 }],
      [{ v: '总长度 (m)', s: 5 }, { v: Number(result.total.length.toFixed(3)), s: 2 }],
      [{ v: '总重量 (t)', s: 5 }, { v: Number(result.total.weight.toFixed(3)), s: 2 }],
      [{ v: '生成时间', s: 5 }, { v: new Date().toLocaleString('zh-CN'), s: 2 }],
      [],
      [{ v: '说明：长度/重量/体积来自 IFC 数量集（Qto_*BaseQuantities）或同名属性；缺失的构件不计入对应合计。', s: 8 }]
    ];
    return { name: '筛选说明', columns: [22, 60], rows: lines, headerRows: 0, freezeRows: 0, autoFilter: false };
  }

  function fileBase() {
    var name = $('#exportName').value.trim() || '构件汇总';
    return name.replace(/[\\/:*?"<>|]/g, '').slice(0, 60);
  }

  function stamp() {
    var d = new Date();
    function two(n) { return n < 10 ? '0' + n : '' + n; }
    return d.getFullYear() + two(d.getMonth() + 1) + two(d.getDate()) + '-' + two(d.getHours()) + two(d.getMinutes());
  }

  function download(blob, filename) {
    var url = URL.createObjectURL(blob);
    var link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 5000);
  }

  function exportExcel() {
    if (!state.model) { toast('请先载入 IFC 模型'); return; }
    var rows = exportRows();
    if (!rows.length) { toast('当前没有可导出的构件'); return; }
    var sheets = [];
    if (state.exportWhat !== 'detail') sheets.push(summarySheetRows(rows));
    if (state.exportWhat !== 'summary') sheets.push(detailSheet(rows));
    if (state.exportWhat === 'both') sheets.push(infoSheet(rows));
    try {
      var bytes = XlsxLite.build(sheets);
      download(new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
        fileBase() + '-' + stamp() + '.xlsx');
      toast('已导出 ' + fmtInt(rows.length) + ' 个构件 · ' + sheets.length + ' 个工作表');
    } catch (error) {
      console.error(error);
      toast('导出失败：' + error.message);
    }
  }

  function exportCsv() {
    if (!state.model) { toast('请先载入 IFC 模型'); return; }
    var rows = exportRows();
    if (!rows.length) { toast('当前没有可导出的构件'); return; }
    var result = groupRows(rows);
    var header = result.keys.map(tail);
    state.measures.forEach(function (id) { header.push(MEASURE_DEFS[id].label + '(' + MEASURE_DEFS[id].unit + ')'); });
    var lines = [header];
    result.groups.forEach(function (group) {
      var line = group.parts.slice();
      state.measures.forEach(function (id) { line.push((group.agg[id] || 0).toFixed(MEASURE_DEFS[id].digits)); });
      lines.push(line);
    });
    var total = ['合计'];
    for (var i = 1; i < result.keys.length; i++) total.push('');
    state.measures.forEach(function (id) { total.push((result.total[id] || 0).toFixed(MEASURE_DEFS[id].digits)); });
    lines.push(total);

    var text = '\ufeff' + XlsxLite.csv(lines);
    download(new Blob([text], { type: 'text/csv;charset=utf-8' }), fileBase() + '-汇总-' + stamp() + '.csv');
    toast('已导出汇总 CSV');
  }

  /* ------------------------------------------------------------------ modal */
  var modalState = null;

  function openProps() {
    if (!state.model) { toast('请先载入模型'); return; }
    modalState = {
      columns: new Set(state.columnSet),
      lengthKey: state.lengthKey,
      lengthUnit: state.lengthUnit,
      query: ''
    };
    $('#modalTitle').textContent = '属性列与字段映射';
    $('#modalApply').textContent = '应用';
    renderModal();
    $('#modal').hidden = false;
    $('#modalApply').onclick = applyModal;
  }

  function renderModal() {
    var model = state.model;
    var groups = { '基本': [], '类型': [], '属性集': [], '数量': [] };
    model.keys.forEach(function (meta) {
      var bucket = meta.source === '数量' ? '数量' : (meta.source === '基本' ? '基本' : '属性集');
      groups[bucket].push(meta);
    });

    var query = modalState.query.toLowerCase();
    function matchesQuery(meta) {
      if (!query) return true;
      return meta.key.toLowerCase().indexOf(query) !== -1;
    }

    var html = '<div class="prop-toolbar">' +
      '<div class="search"><svg viewBox="0 0 16 16" class="ico"><circle cx="7" cy="7" r="4.4" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="m10.4 10.4 3 3" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>' +
      '<input id="propSearch" type="search" placeholder="搜索属性，例如 长度 / 施工区域" value="' + esc(modalState.query) + '"></div>' +
      '<span class="spacer"></span>' +
      '<button class="mini" id="propAll">全选</button>' +
      '<button class="mini" id="propNone">清空</button>' +
      '<button class="mini" id="propDefault">恢复默认</button>' +
      '</div>';

    var numericKeys = model.keys.filter(function (meta) { return meta.numeric && meta.count > 0; });
    html += '<div class="mapping">' +
      '<div class="field"><label class="field-label" for="mapLength">长度字段（用于长度筛选与汇总）</label>' +
      '<select id="mapLength" class="select">' +
      '<option value="">（不合计长度）</option>' +
      numericKeys.map(function (meta) {
        return '<option value="' + esc(meta.key) + '"' + (meta.key === modalState.lengthKey ? ' selected' : '') + '>' +
          esc(meta.key) + '</option>';
      }).join('') + '</select></div>' +
      '<div class="field"><label class="field-label" for="mapUnit">长度的原始单位</label>' +
      '<select id="mapUnit" class="select">' +
      '<option value="mm"' + (modalState.lengthUnit === 'mm' ? ' selected' : '') + '>毫米 (mm)</option>' +
      '<option value="m"' + (modalState.lengthUnit === 'm' ? ' selected' : '') + '>米 (m)</option>' +
      '</select></div>' +
      '</div>';

    var any = false;
    ['基本', '属性集', '数量', '类型'].forEach(function (name) {
      var list = groups[name].filter(matchesQuery);
      if (!list.length) return;
      any = true;
      html += '<div class="prop-group"><h4>' + name + ' <span class="hint-inline">' + list.length + ' 项</span><span class="line"></span></h4><div class="prop-list">';
      list.forEach(function (meta) {
        var checked = modalState.columns.has(meta.key);
        var pinned = meta.key === modalState.lengthKey;
        var parts = String(meta.key).split('.');
        var pfx = parts.length > 1 ? parts[0].replace(/^Pset_|^Qto_/, '') : '';
        html += '<label class="prop-item' + (pinned ? ' pinned' : '') + '">' +
          '<input type="checkbox" data-prop="' + esc(meta.key) + '"' + (checked ? ' checked' : '') + '>' +
          '<span class="name" title="' + esc(meta.key) + '">' +
          (pfx ? '<span class="pfx">' + esc(pfx) + '</span> · ' : '') + esc(tail(meta.key)) + '</span>' +
          '<span class="meta">' + (meta.numeric ? '数值' : '文本') + '</span></label>';
      });
      html += '</div></div>';
    });
    if (!any) html += '<p class="hint">没有匹配的属性。</p>';

    var body = $('#modalBody');
    body.innerHTML = html;

    $('#propSearch').oninput = function () {
      modalState.query = this.value;
      renderModal();
      var input = $('#propSearch');
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    };
    body.onclick = function (event) {
      var mini = event.target.closest('.mini');
      if (mini) {
        if (mini.id === 'propAll') model.keys.forEach(function (meta) { modalState.columns.add(meta.key); });
        if (mini.id === 'propNone') modalState.columns.clear();
        if (mini.id === 'propDefault') {
          modalState.columns = new Set(defaultColumns(state.model));
        }
        renderModal();
        return;
      }
    };
    body.onchange = function (event) {
      var input = event.target;
      if (input.dataset.prop) {
        if (input.checked) modalState.columns.add(input.dataset.prop);
        else modalState.columns.delete(input.dataset.prop);
      }
      if (input.id === 'mapLength') modalState.lengthKey = input.value || null;
      if (input.id === 'mapUnit') modalState.lengthUnit = input.value;
    };
  }

  function applyModal() {
    if (!modalState) return;
    var draft = modalState;
    closeModal();
    state.lengthKey = draft.lengthKey;
    state.lengthUnit = draft.lengthUnit;
    setColumns(state.model.keys.filter(function (meta) { return draft.columns.has(meta.key); })
      .map(function (meta) { return meta.key; }));
    if (state.sort.key && state.columns.indexOf(state.sort.key) === -1) {
      state.sort.key = state.columns[0] || '名称';
    }
    state.page = 0;
    state.lastFiltered = filteredRows();
    renderAll();
    toast('已更新显示列（' + state.columns.length + ' 列）');
  }

  function closeModal() {
    $('#modal').hidden = true;
    modalState = null;
  }

  /* --------------------------------------------------------- 按清单定向选取 */
  function pickCandidates(row, field) {
    var values = [];
    function push(value) {
      if (value !== null && value !== undefined && value !== '') values.push(String(value));
    }
    if (field === '名称') { push(row.name); return values; }
    if (field === 'GlobalId') { push(row.guid); return values; }
    if (field === '类型') { push(row.typeName); return values; }

    push(row.name);
    push(row.guid);
    push(row.typeName);
    Object.keys(row.props || {}).forEach(function (key) {
      if (/(构件编号|编号|mark|tag|elementid|构件id)/i.test(tail(key))) push(row.props[key]);
    });
    return values;
  }

  function openPickList() {
    if (!state.model) { toast('请先载入模型或读取 Connect 选择'); return; }
    modalState = null;
    $('#modalTitle').textContent = '按清单选取构件';
    $('#modalBody').innerHTML =
      '<p class="pick-hint">从 Excel 复制「构件编号」或名称一列直接粘贴，每行一个；也支持制表符、逗号、分号分隔。匹配到的构件会被勾选，可核对后只导出这些。</p>' +
      '<textarea id="pickText" class="pick-area" placeholder="KL-1-X01\nKL-1-X02\nKL-1-X03"></textarea>' +
      '<div class="pick-row">' +
        '<div class="field"><label class="field-label" for="pickField">匹配字段</label>' +
          '<select id="pickField" class="select">' +
            '<option value="auto">自动（名称 / 编号 / GlobalId）</option>' +
            '<option value="名称">名称</option>' +
            '<option value="GlobalId">GlobalId</option>' +
            '<option value="code">构件编号 / Mark</option>' +
            '<option value="类型">类型</option>' +
          '</select></div>' +
        '<label class="pick-check"><input type="checkbox" id="pickAppend"> 追加到当前选择</label>' +
        '<label class="pick-check"><input type="checkbox" id="pickOnly" checked> 只看匹配结果</label>' +
      '</div>' +
      '<div class="pick-summary" id="pickSummary">共 ' + fmtInt(state.model.rows.length) + ' 个构件可用于匹配</div>';
    $('#modalApply').textContent = '选取';
    $('#modalApply').onclick = applyPickList;
    $('#modal').hidden = false;
    setTimeout(function () { var area = $('#pickText'); if (area) area.focus(); }, 30);
  }

  function applyPickList() {
    var tokens = ($('#pickText').value || '')
      .split(/[\s,;\t]+/)
      .map(function (token) { return token.trim(); })
      .filter(Boolean);
    if (!tokens.length) { toast('请先粘贴要选取的编号清单'); return; }

    var field = $('#pickField').value;
    var append = $('#pickAppend').checked;
    var only = $('#pickOnly').checked;
    var wanted = new Set(tokens.map(function (token) { return token.toLowerCase(); }));
    var matched = new Set();
    var rows = [];

    state.model.rows.forEach(function (row) {
      var candidates = pickCandidates(row, field);
      for (var i = 0; i < candidates.length; i++) {
        var key = candidates[i].toLowerCase();
        if (wanted.has(key)) {
          matched.add(key);
          rows.push(row);
          break;
        }
      }
    });

    if (!rows.length) {
      toast('没有匹配到构件，请检查编号或换个匹配字段');
      return;
    }

    if (!append) state.selection.clear();
    rows.forEach(function (row) { state.selection.add(row.id); });
    if (only) state.onlySelected = true;

    closeModal();
    state.page = 0;
    updateSelectionVisuals();

    var missing = tokens.length - matched.size;
    toast('匹配 ' + fmtInt(rows.length) + ' 个构件' + (missing > 0 ? '，' + missing + ' 条未匹配' : ''), 3200);
  }

  /* ----------------------------------------------------------------- events */
  function bind() {
    $('#btnPick').addEventListener('click', function () { $('#fileInput').click(); });
    $('#dropZone').addEventListener('click', function () { $('#fileInput').click(); });
    $('#dropZone').addEventListener('keydown', function (event) {
      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); $('#fileInput').click(); }
    });
    $('#fileInput').addEventListener('change', function () {
      var file = this.files && this.files[0];
      this.value = '';
      if (file) readFile(file);
    });
    $('#btnDemo').addEventListener('click', loadDemo);

    var drop = $('#dropZone');
    ['dragenter', 'dragover'].forEach(function (type) {
      drop.addEventListener(type, function (event) {
        event.preventDefault();
        drop.classList.add('dragging');
      });
    });
    ['dragleave', 'dragend', 'drop'].forEach(function (type) {
      drop.addEventListener(type, function (event) {
        event.preventDefault();
        drop.classList.remove('dragging');
      });
    });
    drop.addEventListener('drop', function (event) {
      event.preventDefault();
      event.stopPropagation();
      drop.classList.remove('dragging');
      var file = event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files[0];
      if (file) readFile(file);
    });
    window.addEventListener('dragover', function (event) { event.preventDefault(); });
    window.addEventListener('drop', function (event) {
      event.preventDefault();
      var file = event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files[0];
      if (file) readFile(file);
    });

    $('#btnResetFilters').addEventListener('click', resetFilters);

    $('#facets').addEventListener('click', function (event) {
      var chip = event.target.closest('.chip');
      if (chip) {
        var key = chip.dataset.facet;
        var value = chip.dataset.value;
        var set = state.facets[key];
        if (!set) return;
        if (set.has(value)) set.delete(value);
        else set.add(value);
        state.page = 0;
        refresh();
        return;
      }
      var more = event.target.closest('[data-facet-more]');
      if (more) {
        var facetKey = more.dataset.facetMore;
        state.facetExpanded[facetKey] = !state.facetExpanded[facetKey];
        renderFacets();
      }
    });

    $('#lengthPresets').addEventListener('click', function (event) {
      var button = event.target.closest('button[data-min]');
      if (!button) return;
      var min = button.dataset.min === '' ? null : Number(button.dataset.min);
      var max = button.dataset.max === '' ? null : Number(button.dataset.max);
      state.lengthMin = min;
      state.lengthMax = max;
      state.page = 0;
      refresh();
    });

    ['lenMin', 'lenMax'].forEach(function (id) {
      $('#' + id).addEventListener('input', debounce(function () {
        var minInput = $('#lenMin').value.trim();
        var maxInput = $('#lenMax').value.trim();
        state.lengthMin = minInput === '' ? null : Number(minInput);
        state.lengthMax = maxInput === '' ? null : Number(maxInput);
        state.page = 0;
        refresh();
      }, 220));
    });

    $('#btnAddCondition').addEventListener('click', function () {
      if (!state.model) { toast('请先载入模型'); return; }
      addCondition();
    });

    $('#conditionList').addEventListener('click', function (event) {
      var del = event.target.closest('[data-del-cond]');
      if (del) {
        var id = Number(del.dataset.delCond);
        state.conditions = state.conditions.filter(function (condition) { return condition.id !== id; });
        renderConditions();
        refresh();
      }
    });

    $('#conditionList').addEventListener('change', function (event) {
      var select = event.target;
      var id = Number(select.dataset.condKey || select.dataset.condOp);
      var condition = state.conditions.filter(function (item) { return item.id === id; })[0];
      if (!condition) return;
      if (select.dataset.condKey) condition.key = select.value;
      if (select.dataset.condOp) condition.op = select.value;
      renderConditions();
      refresh();
    });

    $('#conditionList').addEventListener('input', function (event) {
      var input = event.target;
      if (!input.dataset.condVal) return;
      var id = Number(input.dataset.condVal);
      var condition = state.conditions.filter(function (item) { return item.id === id; })[0];
      if (!condition) return;
      condition.value = input.value;
      refresh();
    });

    $('#search').addEventListener('input', debounce(function () {
      state.search = this.value.trim();
      state.page = 0;
      refresh();
    }, 160));

    document.addEventListener('keydown', function (event) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        $('#search').focus();
        $('#search').select();
      }
      if (event.key === 'Escape' && !$('#modal').hidden) closeModal();
    });

    $('#gridHead').addEventListener('click', function (event) {
      var th = event.target.closest('th[data-sort]');
      if (th) {
        var key = th.dataset.sort;
        if (state.sort.key === key) state.sort.dir = state.sort.dir === 'asc' ? 'desc' : 'asc';
        else state.sort = { key: key, dir: 'asc' };
        renderTable();
      }
    });

    $('#gridHead').addEventListener('change', function (event) {
      if (event.target.id !== 'checkPage') return;
      var sorted = sortedRows(state.lastFiltered);
      var start = state.page * state.pageSize;
      sorted.slice(start, start + state.pageSize).forEach(function (row) {
        if (event.target.checked) state.selection.add(row.id);
        else state.selection.delete(row.id);
      });
      updateSelectionVisuals();
    });

    $('#gridBody').addEventListener('click', function (event) {
      var control = event.target.closest('input[type=checkbox]');
      var tr = event.target.closest('tr[data-id]');
      if (!tr) return;
      var id = tr.dataset.id;
      if (control) {
        if (control.checked) state.selection.add(id);
        else state.selection.delete(id);
      } else if (event.target.closest('td.check')) {
        return;
      } else if (!window.getSelection().toString()) {
        if (state.selection.has(id)) state.selection.delete(id);
        else state.selection.add(id);
      }
      updateSelectionVisuals();
    });

    $('#btnSelectPage').addEventListener('click', function () {
      var sorted = sortedRows(state.lastFiltered);
      var start = state.page * state.pageSize;
      sorted.slice(start, start + state.pageSize).forEach(function (row) { state.selection.add(row.id); });
      updateSelectionVisuals();
    });
    $('#btnClearSelection').addEventListener('click', function () {
      state.selection.clear();
      updateSelectionVisuals();
    });

    $('#pageSize').addEventListener('change', function () {
      state.pageSize = Number(this.value);
      state.page = 0;
      renderTable();
    });
    $('#btnPrev').addEventListener('click', function () {
      if (state.page > 0) { state.page--; renderTable(); }
    });
    $('#btnNext').addEventListener('click', function () {
      var pages = Math.ceil(state.lastFiltered.length / state.pageSize);
      if (state.page < pages - 1) { state.page++; renderTable(); }
    });

    $('#activeFilters').addEventListener('click', function (event) {
      var facetButton = event.target.closest('[data-clear-facet]');
      if (facetButton) {
        var key = facetButton.dataset.clearFacet;
        var value = facetButton.dataset.value;
        if (state.facets[key]) state.facets[key].delete(value);
        refresh();
        return;
      }
      var condButton = event.target.closest('[data-clear-cond]');
      if (condButton) {
        var id = Number(condButton.dataset.clearCond);
        state.conditions = state.conditions.filter(function (condition) { return condition.id !== id; });
        renderConditions();
        refresh();
        return;
      }
      var clear = event.target.closest('[data-clear]');
      if (clear) {
        if (clear.dataset.clear === 'length') {
          state.lengthMin = null;
          state.lengthMax = null;
          $('#lenMin').value = '';
          $('#lenMax').value = '';
        }
        if (clear.dataset.clear === 'search') {
          state.search = '';
          $('#search').value = '';
        }
        refresh();
      }
    });

    $('#groupChips').addEventListener('click', function (event) {
      var chip = event.target.closest('[data-group]');
      if (!chip) return;
      var key = chip.dataset.group;
      var index = state.groupBy.indexOf(key);
      if (index !== -1) {
        if (state.groupBy.length > 1) state.groupBy.splice(index, 1);
        else toast('至少保留一个分组字段');
      } else {
        if (state.groupBy.length >= 3) { toast('最多同时按 3 个字段分组'); return; }
        state.groupBy.push(key);
      }
      renderSummary();
    });

    $('#measureChips').addEventListener('click', function (event) {
      var chip = event.target.closest('[data-measure]');
      if (!chip) return;
      var id = chip.dataset.measure;
      var index = state.measures.indexOf(id);
      if (index !== -1) {
        if (state.measures.length > 1) state.measures.splice(index, 1);
        else toast('至少保留一个度量');
      } else {
        state.measures.push(id);
      }
      renderSummary();
    });

    $('#sumTable').addEventListener('click', function (event) {
      var row = event.target.closest('tr[data-drill]');
      if (!row) return;
      var group = (state.summaryGroups || [])[Number(row.dataset.drill)];
      if (group && group.parts) drillDown(group.parts);
    });

    $('#btnColumns').addEventListener('click', openProps);
    $('#modalApply').addEventListener('click', applyModal);
    $('#modal').addEventListener('click', function (event) {
      if (event.target.dataset.close) closeModal();
    });

    $('#btnExport').addEventListener('click', exportExcel);
    $('#btnExportFull').addEventListener('click', exportExcel);
    $('#btnExportCsv').addEventListener('click', exportCsv);
    $('#btnExportCsv2').addEventListener('click', exportCsv);

    $('#exportScope').addEventListener('change', function () {
      state.exportScope = this.value;
      renderExportMeta();
    });
    $('#exportWhat').addEventListener('change', function () {
      state.exportWhat = this.value;
      renderExportMeta();
    });

    /* Connect 视口选择 */
    $('#btnConnect').addEventListener('click', pullConnectSelection);
    $('#btnRefreshSelection').addEventListener('click', pullConnectSelection);
    $('#btnBackToFile').addEventListener('click', backToFile);
    $('#followToggle').addEventListener('change', function () {
      state.followSelection = this.checked;
      if (this.checked && state.connectCount > 0) pullConnectSelection();
    });

    /* 定向选取 */
    $('#btnOnlySelected').addEventListener('click', function () {
      if (!state.onlySelected && !state.selection.size) {
        toast('先在列表里勾选构件，或按清单选取');
        return;
      }
      state.onlySelected = !state.onlySelected;
      state.page = 0;
      refresh();
      updateSelectionVisuals();
    });
    $('#btnPickList').addEventListener('click', openPickList);
  }

  /* ------------------------------------------------------------------- boot */
  function boot() {
    bind();
    if (EMBEDDED) {
      $('#modeBadge').dataset.mode = 'connect';
      $('#modeText').textContent = 'Trimble Connect 扩展';
      $('#brandSub').textContent = '在 Connect 中按属性筛选与汇总';
    }
    window.addEventListener('tc:ready', function (event) {
      $('#modeBadge').dataset.mode = 'connect';
      $('#modeText').textContent = 'Trimble Connect 扩展';
      $('#btnConnect').hidden = false;
      var detail = event.detail || {};
      if (detail.project && detail.project.name) {
        $('#brandSub').textContent = detail.project.name;
      }
    });
    window.addEventListener('tc:selection', function (event) {
      var count = (event.detail && event.detail.count) || 0;
      updateConnectBadge(count);
      if (state.source === 'connect') updateSourceBanner();
      if (state.followSelection && count > 0) {
        clearTimeout(selectionTimer);
        selectionTimer = setTimeout(pullConnectSelection, 280);
      }
    });
    window.addEventListener('tc:command', function (event) {
      if (event.detail === 'export') exportExcel();
      if (event.detail === 'columns') openProps();
      if (event.detail === 'selection') pullConnectSelection();
    });

    if (!EMBEDDED && window.DEMO_IFC) {
      setTimeout(loadDemo, 120);
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
