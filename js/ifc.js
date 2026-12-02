/*!
 * ifc-lite.js — a dependency-free IFC (STEP / ISO-10303-21) reader that
 * extracts构件属性 without touching geometry.
 *
 * It parses the SPF structure itself, then resolves the generic relationships
 * (IfcRelDefinesByProperties / ByType / ContainedInSpatialStructure /
 * AssociatesMaterial) so every element ends up with a flat property bag:
 *   类别, 类型, 楼层, 材质, and Pset_xxx.属性 / Qto_xxx.数量
 *
 * Exposes: window.IfcLite.parse(text, { fileName })
 */
(function (global) {
  'use strict';

  /* ------------------------------------------------------------------ labels */
  var CATEGORY_ZH = {
    IFCBEAM: '梁',
    IFCCOLUMN: '柱',
    IFCMEMBER: '杆件/支撑',
    IFCPLATE: '板件',
    IFCSLAB: '楼板',
    IFCWALL: '墙',
    IFCWALLSTANDARDCASE: '墙',
    IFCWALLELEMENTEDCASE: '墙',
    IFCDOOR: '门',
    IFCWINDOW: '窗',
    IFCOPENINGELEMENT: '洞口',
    IFCSTAIR: '楼梯',
    IFCSTAIRFLIGHT: '梯段',
    IFCROOF: '屋面',
    IFCFOOTING: '基础',
    IFCPILE: '桩',
    IFCCURTAINWALL: '幕墙',
    IFCRAILING: '栏杆',
    IFCRAMP: '坡道',
    IFCRAMPFLIGHT: '坡段',
    IFCFURNISHINGELEMENT: '家具',
    IFCBUILDINGELEMENTPROXY: '通用构件',
    IFCPIPESEGMENT: '管段',
    IFCDUCTSEGMENT: '风管段',
    IFCCABLECARRIERSEGMENT: '桥架段',
    IFCFLOWTERMINAL: '末端',
    IFCREINFORCINGBAR: '钢筋',
    IFCREINFORCINGMESH: '钢筋网',
    IFCTENDON: '预应力筋',
    IFCDISCRETEACCESSORY: '附件',
    IFCMECHANICALFASTENER: '连接件',
    IFCTRANSPORTELEMENT: '运输构件',
    IFCANNOTATION: '标注',
    IFCGRID: '轴网',
    IFCSPACE: '空间',
    IFCSITE: '场地',
    IFCBUILDING: '建筑',
    IFCBUILDINGSTOREY: '楼层'
  };

  var SPATIAL = {
    IFCBUILDINGSTOREY: 1,
    IFCBUILDING: 1,
    IFCSITE: 1,
    IFCSPACE: 1,
    IFCPROJECT: 1
  };

  var PRODUCT_TYPES = {};
  Object.keys(CATEGORY_ZH).forEach(function (k) {
    if (!SPATIAL[k]) PRODUCT_TYPES[k] = 1;
  });

  /* ----------------------------------------------------------------- helpers */
  function isDigit(c) {
    return c >= 48 && c <= 57;
  }
  function isSpace(c) {
    return c === 32 || c === 9 || c === 10 || c === 13;
  }

  function skipString(text, i) {
    // i points at the opening quote
    var n = text.length;
    i++;
    while (i < n) {
      var c = text.charCodeAt(i);
      if (c === 39) {
        if (text.charCodeAt(i + 1) === 39) {
          i += 2;
          continue;
        }
        return i + 1;
      }
      i++;
    }
    return n;
  }

  function skipComment(text, i) {
    var end = text.indexOf('*/', i + 2);
    return end === -1 ? text.length : end + 2;
  }

  function findClose(text, openIndex) {
    var n = text.length;
    var depth = 0;
    var i = openIndex;
    while (i < n) {
      var c = text.charCodeAt(i);
      if (c === 39) {
        i = skipString(text, i);
        continue;
      }
      if (c === 47 && text.charCodeAt(i + 1) === 42) {
        i = skipComment(text, i);
        continue;
      }
      if (c === 40) depth++;
      else if (c === 41) {
        depth--;
        if (depth === 0) return i;
      }
      i++;
    }
    return n;
  }

  /* ------------------------------------------------------- IFC string decoding */
  var enc = (typeof TextDecoder !== 'undefined') ? new TextDecoder('utf-8') : null;

  function decodeEscapes(raw) {
    if (raw.indexOf('\\') === -1) return raw;
    var out = '';
    var i = 0;
    var n = raw.length;
    while (i < n) {
      var c = raw[i];
      if (c !== '\\') {
        out += c;
        i++;
        continue;
      }
      var buf = raw.slice(i, i + 4).toUpperCase();
      if (buf === '\\X2\\' || buf === '\\X4\\') {
        var close = raw.indexOf('\\X0\\', i + 4);
        if (close === -1) {
          out += c;
          i++;
          continue;
        }
        var hex = raw.slice(i + 4, close);
        var width = buf === '\\X2\\' ? 4 : 8;
        for (var p = 0; p + width <= hex.length; p += width) {
          var code = parseInt(hex.substr(p, width), 16);
          if (!isNaN(code)) out += String.fromCodePoint(code);
        }
        i = close + 4;
        continue;
      }
      if (raw.substr(i, 3).toUpperCase() === '\\S\\') {
        var ch = raw[i + 3];
        if (ch) out += String.fromCharCode(ch.charCodeAt(0) + 128);
        i += 4;
        continue;
      }
      if (raw[i + 1] === '\\') {
        out += '\\';
        i += 2;
        continue;
      }
      out += c;
      i++;
    }
    return out;
  }

  function unquote(text, s, e) {
    // s points at the opening quote, e is one past the closing quote
    var raw = text.slice(s + 1, e - 1);
    if (raw.indexOf("''") !== -1) raw = raw.split("''").join("'");
    return decodeEscapes(raw);
  }

  /* ------------------------------------------------------------- value reader */
  var NUM_RE = /[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/y;

  function Reader(text, start, end) {
    this.text = text;
    this.i = start;
    this.end = end;
  }

  Reader.prototype.ws = function () {
    while (this.i < this.end && isSpace(this.text.charCodeAt(this.i))) this.i++;
  };

  Reader.prototype.value = function () {
    var text = this.text;
    this.ws();
    if (this.i >= this.end) return { k: 'null' };
    var c = text.charCodeAt(this.i);
    var ch = text[this.i];

    if (c === 35) {
      // #123
      var j = this.i + 1;
      var id = 0;
      while (j < this.end) {
        var d = text.charCodeAt(j);
        if (d < 48 || d > 57) break;
        id = id * 10 + (d - 48);
        j++;
      }
      this.i = j;
      return { k: 'ref', v: id };
    }
    if (c === 39) {
      var e = skipString(text, this.i);
      var s = this.i;
      this.i = Math.min(e, this.end);
      return { k: 'str', v: unquote(text, s, e) };
    }
    if (c === 40) {
      var list = [];
      this.i++;
      for (;;) {
        this.ws();
        if (this.i >= this.end) break;
        if (text.charCodeAt(this.i) === 41) {
          this.i++;
          break;
        }
        list.push(this.value());
        this.ws();
        if (text.charCodeAt(this.i) === 44) this.i++;
      }
      return { k: 'list', v: list };
    }
    if (ch === '$') {
      this.i++;
      return { k: 'null' };
    }
    if (ch === '*') {
      this.i++;
      return { k: 'star' };
    }
    if (ch === '.') {
      var end = text.indexOf('.', this.i + 1);
      if (end === -1 || end > this.end) end = this.end;
      var en = text.slice(this.i + 1, end).toUpperCase();
      this.i = Math.min(end + 1, this.end);
      return { k: 'enum', v: en };
    }
    if (ch === '"') {
      var q = text.indexOf('"', this.i + 1);
      if (q === -1) q = this.end;
      var bin = text.slice(this.i + 1, q);
      this.i = Math.min(q + 1, this.end);
      return { k: 'str', v: bin };
    }
    if (ch === '(') return this.value();

    // number? (IFC reals may carry an exponent, e.g. 1.E-05)
    NUM_RE.lastIndex = this.i;
    var mnum = NUM_RE.exec(text);
    if (mnum && mnum.index === this.i) {
      this.i += mnum[0].length;
      return { k: 'num', v: parseFloat(mnum[0]) };
    }

    // typed value (IFCLABEL('x'), IFCREAL(1.5), ...)
    var start = this.i;
    var k2 = this.i;
    while (k2 < this.end) {
      var cc = text.charCodeAt(k2);
      if ((cc >= 65 && cc <= 90) || (cc >= 97 && cc <= 122) || (cc >= 48 && cc <= 57) || cc === 95) {
        k2++;
        continue;
      }
      break;
    }
    var word = text.slice(start, k2);
    this.i = k2;
    this.ws();
    if (text.charCodeAt(this.i) === 40) {
      var typedArgs = this.value();
      return { k: 'typed', name: word.toUpperCase(), v: typedArgs.v || [] };
    }
    return { k: 'str', v: word };
  };

  function readList(entity, get) {
    // entity args are already a list of values
    return entity ? entity : [];
  }

  /* ------------------------------------------------------------------ unwrap */
  function primitive(value, ctx) {
    if (!value) return null;
    switch (value.k) {
      case 'str':
        return value.v;
      case 'num':
        return value.v;
      case 'enum':
        if (value.v === 'T') return true;
        if (value.v === 'F') return false;
        return value.v;
      case 'ref':
        var target = ctx.argsOf(value.v);
        if (!target || !target.v || !target.v.length) return null;
        return primitive(target.v[0], ctx);
      case 'typed':
        if (!value.v.length) return null;
        return primitive(value.v[0], ctx);
      case 'list':
        return value.v.map(function (x) {
          return primitive(x, ctx);
        });
      default:
        return null;
    }
  }

  function asNumber(value, ctx) {
    var p = primitive(value, ctx);
    if (typeof p === 'number') return p;
    if (typeof p === 'string' && p.trim() !== '' && !isNaN(Number(p))) return Number(p);
    return null;
  }

  function asString(value, ctx) {
    var p = primitive(value, ctx);
    if (p === null || p === undefined) return '';
    if (typeof p === 'boolean') return p ? '是' : '否';
    if (Array.isArray(p)) return p.join(', ');
    return String(p);
  }

  /* ------------------------------------------------------------ entity tables */
  function Table(text, entries) {
    this.text = text;
    this.entries = entries; // Map id -> {t, s, e}
    this.cache = new Map();
  }

  Table.prototype.type = function (id) {
    var e = this.entries.get(id);
    return e ? e.t : null;
  };

  Table.prototype.exists = function (id) {
    return this.entries.has(id);
  };

  Table.prototype.args = function (id) {
    var cached = this.cache.get(id);
    if (cached) return cached;
    var e = this.entries.get(id);
    if (!e) return null;
    var r = new Reader(this.text, e.s, e.e);
    var list = [];
    r.ws();
    while (r.i < r.end) {
      list.push(r.value());
      r.ws();
      if (this.text.charCodeAt(r.i) === 44) r.i++;
      else break;
    }
    var out = { t: e.t, v: list };
    if (this.cache.size > 60000) this.cache.clear();
    this.cache.set(id, out);
    return out;
  };

  Table.prototype.refsOf = function (id, index) {
    var a = this.args(id);
    if (!a || !a.v[index] || a.v[index].k !== 'list') return [];
    return a.v[index].v.map(function (x) {
      return x.k === 'ref' ? x.v : null;
    }).filter(Boolean);
  };

  Table.prototype.refOf = function (id, index) {
    var a = this.args(id);
    if (!a || !a.v[index] || a.v[index].k !== 'ref') return null;
    return a.v[index].v;
  };

  /* ------------------------------------------------------------- main parser */
  async function parse(text, options) {
    options = options || {};
    var t0 = (typeof performance !== 'undefined' ? performance.now() : Date.now());
    var yieldEvery = 34; // ms
    var lastYield = t0;

    async function breathe() {
      var now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      if (now - lastYield >= yieldEvery) {
        lastYield = now;
        if (options.onProgress) options.onProgress(0.15 + 0.85 * progress, progressLabel);
        await new Promise(function (r) {
          setTimeout(r, 0);
        });
      }
    }

    var progress = 0;
    var progressLabel = '解析文件';

    // --- 1. locate the DATA section ---------------------------------------
    var dataAt = text.indexOf('DATA;');
    if (dataAt === -1) throw new Error('不是有效的 IFC 文件：找不到 DATA 段。');
    var schema = /FILE_SCHEMA\s*\(\s*\(\s*'([^']+)'/.exec(text);
    schema = schema ? schema[1] : 'IFC';
    var headerEnd = dataAt + 5;

    // --- 2. scan `#id=TYPE(...);` ----------------------------------------
    var entries = new Map();
    var n = text.length;
    var i = headerEnd;
    var count = 0;
    while (i < n) {
      var c = text.charCodeAt(i);
      if (c === 39) {
        i = skipString(text, i);
        continue;
      }
      if (c === 47 && text.charCodeAt(i + 1) === 42) {
        i = skipComment(text, i);
        continue;
      }
      if (c !== 35) {
        i++;
        continue;
      }
      var j = i + 1;
      var id = 0;
      while (j < n && isDigit(text.charCodeAt(j))) {
        id = id * 10 + (text.charCodeAt(j) - 48);
        j++;
      }
      if (!id) {
        i++;
        continue;
      }
      while (j < n && isSpace(text.charCodeAt(j))) j++;
      if (text.charCodeAt(j) !== 61) {
        i = j + 1;
        continue;
      }
      j++;
      while (j < n && isSpace(text.charCodeAt(j))) j++;
      var ts = j;
      while (j < n) {
        var tc = text.charCodeAt(j);
        if ((tc >= 65 && tc <= 90) || (tc >= 97 && tc <= 122) || (tc >= 48 && tc <= 57) || tc === 95) j++;
        else break;
      }
      var typeName = text.slice(ts, j).toUpperCase();
      while (j < n && isSpace(text.charCodeAt(j))) j++;
      if (text.charCodeAt(j) !== 40) {
        i = j + 1;
        continue;
      }
      var close = findClose(text, j);
      entries.set(id, { t: typeName, s: j + 1, e: close });
      count++;
      i = close + 1;
      if ((count & 2047) === 0) {
        progress = Math.min(45, (45 * i) / n);
        await breathe();
      }
    }
    if (!entries.size) throw new Error('IFC 文件中没有找到任何实体。');

    var table = new Table(text, entries);
    var ctx = { argsOf: table.args.bind(table), table: table };

    // --- 3. bucket entities by type --------------------------------------
    var byType = new Map();
    entries.forEach(function (meta, id) {
      var list = byType.get(meta.t);
      if (list) list.push(id);
      else byType.set(meta.t, [id]);
    });
    function ids(type) {
      return byType.get(type) || [];
    }

    progress = 50;
    progressLabel = '解析属性集';
    await breathe();

    // --- 4. property sets -------------------------------------------------
    // psetId -> { name, source: 'pset'|'qto', props: Map(name -> value) }
    var psetCache = new Map();

    function psetInfo(psetId) {
      if (psetCache.has(psetId)) return psetCache.get(psetId);
      var t = table.type(psetId);
      var a = table.args(psetId);
      if (!a) return null;
      var info = { name: a.v[2] && a.v[2].k === 'str' ? a.v[2].v : '', props: new Map(), kind: 'pset' };
      var propIds = [];
      if (t === 'IFCPROPERTYSET' || t === 'IFCPROPERTYSETDEFINITION') {
        propIds = table.refsOf(psetId, 4);
      } else if (t === 'IFCELEMENTQUANTITY') {
        info.kind = 'qto';
        propIds = table.refsOf(psetId, 5);
      } else {
        propIds = table.refsOf(psetId, 4);
      }
      propIds.forEach(function (pid) {
        var pa = table.args(pid);
        if (!pa) return;
        var pt = pa.t;
        var name = pa.v[0] && pa.v[0].k === 'str' ? pa.v[0].v : '';
        if (!name) return;
        var raw = null;
        if (pt === 'IFCPROPERTYSINGLEVALUE') {
          raw = pa.v[2];
        } else if (pt === 'IFCPROPERTYENUMERATEDVALUE') {
          var ev = pa.v[2];
          raw = ev && ev.k === 'list' ? ev.v[0] : ev;
        } else if (pt === 'IFCPROPERTYLISTVALUE') {
          var lv = pa.v[2];
          raw = lv && lv.k === 'list' ? lv.v[0] : lv;
        } else if (pt === 'IFCQUANTITYLENGTH' || pt === 'IFCQUANTITYAREA' ||
                   pt === 'IFCQUANTITYVOLUME' || pt === 'IFCQUANTITYWEIGHT' ||
                   pt === 'IFCQUANTITYCOUNT' || pt === 'IFCQUANTITYNUMBER' ||
                   pt === 'IFCQUANTITYTIME') {
          raw = pa.v[3];
        } else {
          raw = pa.v[2];
        }
        var value = primitive(raw, ctx);
        if (value === null || value === undefined || value === '') return;
        if (!info.props.has(name)) info.props.set(name, value);
      });
      psetCache.set(psetId, info);
      return info;
    }

    // --- 5. relationships -------------------------------------------------
    var elemPsets = new Map(); // elementId -> [psetId]
    var elemType = new Map(); // elementId -> typeId
    var elemStorey = new Map(); // elementId -> structureId
    var elemMaterial = new Map(); // elementId -> materialId
    var discovered = new Set();

    function addPset(list, el, psetId) {
      var arr = list.get(el);
      if (arr) {
        if (arr.indexOf(psetId) === -1) arr.push(psetId);
      } else list.set(el, [psetId]);
    }

    ids('IFCRELDEFINESBYPROPERTIES').forEach(function (rid) {
      var objs = table.refsOf(rid, 4);
      var psetId = table.refOf(rid, 5);
      if (!psetId) return;
      objs.forEach(function (el) {
        discovered.add(el);
        addPset(elemPsets, el, psetId);
      });
    });

    ids('IFCRELDEFINESBYTYPE').forEach(function (rid) {
      var objs = table.refsOf(rid, 4);
      var typeId = table.refOf(rid, 5);
      objs.forEach(function (el) {
        discovered.add(el);
        if (typeId) elemType.set(el, typeId);
      });
    });

    ids('IFCRELCONTAINEDINSPATIALSTRUCTURE').forEach(function (rid) {
      var objs = table.refsOf(rid, 4);
      var structure = table.refOf(rid, 5);
      objs.forEach(function (el) {
        discovered.add(el);
        if (structure) elemStorey.set(el, structure);
      });
    });

    ids('IFCRELASSOCIATESMATERIAL').forEach(function (rid) {
      var objs = table.refsOf(rid, 4);
      var mat = table.refOf(rid, 5);
      objs.forEach(function (el) {
        if (mat) elemMaterial.set(el, mat);
      });
    });

    progress = 62;
    progressLabel = '解析构件';
    await breathe();

    // --- 6. helper: material name through layer / profile indirection -----
    function materialName(matId, depth) {
      if (!matId || (depth || 0) > 5) return '';
      var t = table.type(matId);
      var a = table.args(matId);
      if (!a) return '';
      if (t === 'IFCMATERIAL') {
        return asString(a.v[0], ctx);
      }
      if (t === 'IFCMATERIALLAYERSETUSAGE') {
        return materialName(table.refOf(matId, 0), (depth || 0) + 1);
      }
      if (t === 'IFCMATERIALLAYERSET') {
        var layers = table.refsOf(matId, 1);
        var names = [];
        layers.forEach(function (l) {
          var n2 = materialName(l, (depth || 0) + 1);
          if (n2 && names.indexOf(n2) === -1) names.push(n2);
        });
        if (names.length) return names.join(' / ');
        return asString(a.v[0], ctx);
      }
      if (t === 'IFCMATERIALLAYER') {
        return materialName(table.refOf(matId, 0), (depth || 0) + 1);
      }
      if (t === 'IFCMATERIALPROFILESETUSAGE') {
        return materialName(table.refOf(matId, 0), (depth || 0) + 1);
      }
      if (t === 'IFCMATERIALPROFILESET') {
        var profiles = table.refsOf(matId, 2);
        var pnames = [];
        profiles.forEach(function (p) {
          var nm = materialName(p, (depth || 0) + 1);
          if (nm && pnames.indexOf(nm) === -1) pnames.push(nm);
        });
        if (pnames.length) return pnames.join(' / ');
        return asString(a.v[0], ctx);
      }
      if (t === 'IFCMATERIALPROFILE') {
        return materialName(table.refOf(matId, 2), (depth || 0) + 1);
      }
      if (t === 'IFCMATERIALCONSTITUENTSET' || t === 'IFCMATERIALCONSTITUENT') {
        var mats = table.refsOf(matId, t === 'IFCMATERIALCONSTITUENT' ? 2 : 2);
        var mnames = [];
        mats.forEach(function (m) {
          var nm2 = materialName(m, (depth || 0) + 1);
          if (nm2 && mnames.indexOf(nm2) === -1) mnames.push(nm2);
        });
        if (mnames.length) return mnames.join(' / ');
      }
      return '';
    }

    function structureName(structureId) {
      if (!structureId) return '';
      var a = table.args(structureId);
      if (!a) return '';
      var longName = a.v[7] && a.v[7].k === 'str' ? a.v[7].v : '';
      var name = a.v[2] && a.v[2].k === 'str' ? a.v[2].v : '';
      return longName || name || table.type(structureId);
    }

    // --- 7. element list --------------------------------------------------
    var elementIds = [];
    var seen = new Set();
    function pushElement(id) {
      if (seen.has(id)) return;
      if (!table.exists(id)) return;
      var t = table.type(id);
      if (!t || SPATIAL[t] || t === 'IFCPROJECT') return;
      if (/TYPE$|STYLE$|^IFCREL|^IFCPROPERTY|^IFCQUANTITY|MATERIALPROFILE$/.test(t)) return;
      // only IfcProduct-ish things: they all start with a 22-char GlobalId
      var a = table.args(id);
      if (!a || !a.v.length || a.v[0].k !== 'str' || a.v[0].v.length < 16) return;
      seen.add(id);
      elementIds.push(id);
    }
    discovered.forEach(pushElement);
    ids('IFCBEAM').forEach(pushElement);
    Object.keys(PRODUCT_TYPES).forEach(function (t) {
      ids(t).forEach(pushElement);
    });

    // --- 8. build rows ----------------------------------------------------
    var rows = [];

    for (var ei = 0; ei < elementIds.length; ei++) {
      var id = elementIds[ei];
      var a = table.args(id);
      var entityType = a.t;
      var category = CATEGORY_ZH[entityType] || entityType.replace(/^IFC/, '');
      var guid = asString(a.v[0], ctx);
      var name = asString(a.v[2], ctx) || '(未命名)';
      var objectType = asString(a.v[4], ctx);

      var props = {
        'GlobalId': guid,
        '名称': name,
        'ObjectType': objectType,
        '类别': category
      };

      var typeId = elemType.get(id);
      var typeName = '';
      if (typeId) {
        var ta = table.args(typeId);
        if (ta) {
          typeName = asString(ta.v[2], ctx);
          if (!typeName) typeName = asString(ta.v[4], ctx);
          // property sets attached to the type object are shared by all its instances
          var typePsets = table.refsOf(typeId, 5);
          typePsets.forEach(function (pid) {
            var info = psetInfo(pid);
            if (!info) return;
            info.props.forEach(function (v, k2) {
              var key2 = info.name + '.' + k2;
              if (!(key2 in props)) props[key2] = v;
            });
          });
        }
      }
      if (!typeName) typeName = objectType || category;
      props['类型'] = typeName;

      var storey = structureName(elemStorey.get(id));
      props['楼层'] = storey;

      var matName = materialName(elemMaterial.get(id), 0);
      props['材质'] = matName;

      var psets = elemPsets.get(id) || [];
      for (var pi = 0; pi < psets.length; pi++) {
        var info2 = psetInfo(psets[pi]);
        if (!info2) continue;
        info2.props.forEach(function (v, k3) {
          props[info2.name + '.' + k3] = v;
        });
      }

      var row = {
        id: String(id),
        guid: guid,
        entityType: entityType,
        name: name,
        category: category,
        typeName: typeName,
        storey: storey,
        material: matName,
        props: props
      };
      rows.push(row);

      if ((ei & 255) === 0) {
        progress = 62 + (28 * ei) / elementIds.length;
        await breathe();
      }
    }

    // --- 9. shared metric extraction --------------------------------------
    var summary = summarizeRows(rows);
    var lengthKey = summary.lengthKey;
    var lengthUnit = summary.lengthUnit;

    var projectName = '';
    ids('IFCPROJECT').some(function (pid) {
      var pa = table.args(pid);
      if (pa) projectName = asString(pa.v[2], ctx);
      return true;
    });

    progress = 1;
    if (options.onProgress) options.onProgress(1, '完成');

    return {
      fileName: options.fileName || '',
      schema: schema,
      projectName: projectName,
      rows: rows,
      keys: summary.keys,
      lengthKey: lengthKey,
      lengthUnit: lengthUnit,
      typeNames: summary.typeNames,
      storeyNames: summary.storeyNames,
      materialNames: summary.materialNames,
      stats: {
        entityCount: entries.size,
        elementCount: rows.length,
        elapsed: Math.max(1, Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0))
      }
    };
  }

  /* ------------------------------------------------------------------ metrics
   * Rows in, metrics out. Shared by the IFC reader and the Connect selection
   * reader so both datasets behave identically in the UI.
   */
  function propertySource(key) {
    if (key.indexOf('.') === -1) return '基本';
    if (key.indexOf('Qto_') === 0) return '数量';
    if (key.indexOf('Pset_') === 0) return '属性集';
    return '其他';
  }

  function summarizeRows(rows) {
    var keyStats = new Map();

    function stat(key, value) {
      var s = keyStats.get(key);
      if (!s) {
        s = {
          key: key,
          label: key,
          source: propertySource(key),
          numeric: true,
          count: 0,
          min: Infinity,
          max: -Infinity,
          samples: []
        };
        keyStats.set(key, s);
      }
      if (value === null || value === undefined || value === '') return;
      s.count++;
      if (typeof value === 'number') {
        if (value < s.min) s.min = value;
        if (value > s.max) s.max = value;
      } else {
        s.numeric = false;
      }
      if (s.samples.length < 6) s.samples.push(value);
    }

    for (var i = 0; i < rows.length; i++) {
      var row = rows[i];
      var props = row.props || {};
      var keys = Object.keys(props);

      var qtoLength = null;
      var anyLength = null;
      var qtoWeight = null;
      var anyWeight = null;
      var qtoVolume = null;
      var anyVolume = null;

      for (var j = 0; j < keys.length; j++) {
        var k = keys[j];
        var v = props[k];
        if (typeof v !== 'number') continue;
        var name = k.split('.').pop();
        var isQto = k.indexOf('Qto_') === 0;
        if (/^(length|长度|l)$/i.test(name)) {
          if (isQto) {
            if (qtoLength === null) qtoLength = v;
          } else if (anyLength === null) anyLength = v;
        }
        if (/^(netweight|grossweight|weight|重量|净重)$/i.test(name)) {
          if (isQto) {
            if (qtoWeight === null) qtoWeight = v;
          } else if (anyWeight === null) anyWeight = v;
        }
        if (/^(netvolume|grossvolume|volume|体积)$/i.test(name)) {
          if (isQto) {
            if (qtoVolume === null) qtoVolume = v;
          } else if (anyVolume === null) anyVolume = v;
        }
      }

      row.length = qtoLength !== null ? qtoLength : anyLength;
      row.weight = qtoWeight !== null ? qtoWeight : anyWeight;
      row.volume = qtoVolume !== null ? qtoVolume : anyVolume;

      for (var n = 0; n < keys.length; n++) stat(keys[n], props[keys[n]]);
    }

    // prefer a quantity-set length, then any numeric Length property
    var lengthKey = null;
    keyStats.forEach(function (s) {
      if (!s.numeric || !s.count) return;
      if (!/(^|\.)(length|长度|l)$/i.test(s.key)) return;
      if (!lengthKey) lengthKey = s.key;
      else if (s.key.indexOf('Qto_') === 0 && lengthKey.indexOf('Qto_') !== 0) lengthKey = s.key;
    });

    var median = 0;
    if (lengthKey) {
      var values = [];
      for (var r = 0; r < rows.length; r++) {
        var lv = rows[r].props[lengthKey];
        if (typeof lv === 'number') values.push(lv);
      }
      values.sort(function (a, b) { return a - b; });
      median = values.length ? values[Math.floor(values.length / 2)] : 0;
    }
    // 4000 -> mm, 4.0 -> m; anything tiny stays mm unless it looks metric
    var lengthUnit = 'mm';
    if (median > 0 && median < 40) lengthUnit = 'm';

    var typeNames = new Set();
    var storeyNames = new Set();
    var materialNames = new Set();
    rows.forEach(function (row) {
      if (row.typeName) typeNames.add(row.typeName);
      if (row.storey) storeyNames.add(row.storey);
      if (row.material) materialNames.add(row.material);
    });

    return {
      keys: Array.from(keyStats.values()).filter(function (s) { return s.count > 0; }),
      lengthKey: lengthKey,
      lengthUnit: lengthUnit,
      typeNames: Array.from(typeNames),
      storeyNames: Array.from(storeyNames),
      materialNames: Array.from(materialNames)
    };
  }

  global.IfcLite = {
    parse: parse,
    summarizeRows: summarizeRows,
    propertySource: propertySource,
    CATEGORY_ZH: CATEGORY_ZH
  };
})(typeof window !== 'undefined' ? window : globalThis);
