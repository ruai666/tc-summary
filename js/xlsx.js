/*!
 * xlsx-lite.js — zero-dependency .xlsx writer (ZIP "store" + OOXML).
 *
 *   var bytes = XlsxLite.build([{
 *     name: '汇总',
 *     columns: [20, 12, 10],
 *     rows: [['类型', '数量', '总长(m)'], ['H400', 27, 162]],
 *     headerRows: 1,
 *     freezeRows: 1,
 *     autoFilter: true,
 *     totalRows: [2]
 *   }]);
 *
 * Exposes: window.XlsxLite.build(sheets) -> Uint8Array
 */
(function (global) {
  'use strict';

  var encoder = new TextEncoder();

  /* ------------------------------------------------------------------- crc32 */
  var CRC_TABLE = (function () {
    var table = new Uint32Array(256);
    for (var n = 0; n < 256; n++) {
      var c = n;
      for (var k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c >>> 0;
    }
    return table;
  })();

  function crc32(bytes) {
    var c = 0xffffffff;
    for (var i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  /* --------------------------------------------------------------------- zip */
  function zipStore(files) {
    var chunks = [];
    var central = [];
    var offset = 0;
    var now = new Date();
    var dosTime = ((now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1)) & 0xffff;
    var dosDate = (((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate()) & 0xffff;

    files.forEach(function (file) {
      var nameBytes = encoder.encode(file.name);
      var data = file.data;
      var crc = crc32(data);
      var size = data.length;

      var local = new Uint8Array(30 + nameBytes.length);
      var lv = new DataView(local.buffer);
      lv.setUint32(0, 0x04034b50, true);
      lv.setUint16(4, 20, true);
      lv.setUint16(6, 0x0800, true); // UTF-8 names
      lv.setUint16(8, 0, true); // stored
      lv.setUint16(10, dosTime, true);
      lv.setUint16(12, dosDate, true);
      lv.setUint32(14, crc, true);
      lv.setUint32(18, size, true);
      lv.setUint32(22, size, true);
      lv.setUint16(26, nameBytes.length, true);
      lv.setUint16(28, 0, true);
      local.set(nameBytes, 30);

      chunks.push(local, data);

      var cd = new Uint8Array(46 + nameBytes.length);
      var cv = new DataView(cd.buffer);
      cv.setUint32(0, 0x02014b50, true);
      cv.setUint16(4, 20, true);
      cv.setUint16(6, 20, true);
      cv.setUint16(8, 0x0800, true);
      cv.setUint16(10, 0, true);
      cv.setUint16(12, dosTime, true);
      cv.setUint16(14, dosDate, true);
      cv.setUint32(16, crc, true);
      cv.setUint32(20, size, true);
      cv.setUint32(24, size, true);
      cv.setUint16(28, nameBytes.length, true);
      cv.setUint32(42, offset, true);
      cd.set(nameBytes, 46);
      central.push(cd);

      offset += local.length + size;
    });

    var centralSize = central.reduce(function (a, b) {
      return a + b.length;
    }, 0);

    var end = new Uint8Array(22);
    var ev = new DataView(end.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(8, files.length, true);
    ev.setUint16(10, files.length, true);
    ev.setUint32(12, centralSize, true);
    ev.setUint32(16, offset, true);

    var total = offset + centralSize + 22;
    var out = new Uint8Array(total);
    var at = 0;
    chunks.concat(central).forEach(function (chunk) {
      out.set(chunk, at);
      at += chunk.length;
    });
    out.set(end, at);
    return out;
  }

  /* -------------------------------------------------------------------- xml */
  function esc(s) {
    return String(s)
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function colName(index) {
    var name = '';
    var n = index;
    while (n >= 0) {
      name = String.fromCharCode(65 + (n % 26)) + name;
      n = Math.floor(n / 26) - 1;
    }
    return name;
  }

  function sanitizeSheetName(name, used) {
    var base = String(name || 'Sheet')
      .replace(/[:\\\/\?\*\[\]]/g, ' ')
      .trim()
      .slice(0, 31) || 'Sheet';
    var candidate = base;
    var i = 2;
    while (used[candidate]) {
      var suffix = '(' + i + ')';
      candidate = base.slice(0, 31 - suffix.length) + suffix;
      i++;
    }
    used[candidate] = true;
    return candidate;
  }

  /* ----------------------------------------------------------------- styles */
  var STYLES = [
    '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
    '<numFmts count="2">',
    '<numFmt numFmtId="164" formatCode="0.000"/>',
    '<numFmt numFmtId="165" formatCode="#,##0.000"/>',
    '</numFmts>',
    '<fonts count="5">',
    '<font><sz val="10"/><name val="微软雅黑"/><color theme="1"/></font>',
    '<font><b/><sz val="10"/><name val="微软雅黑"/><color rgb="FFFFFFFF"/></font>',
    '<font><b/><sz val="10"/><name val="微软雅黑"/><color rgb="FF1F3864"/></font>',
    '<font><sz val="14"/><b/><name val="微软雅黑"/><color rgb="FF1F3864"/></font>',
    '<font><i/><sz val="9"/><name val="微软雅黑"/><color rgb="FF6C7A89"/></font>',
    '</fonts>',
    '<fills count="5">',
    '<fill><patternFill patternType="none"/></fill>',
    '<fill><patternFill patternType="gray125"/></fill>',
    '<fill><patternFill patternType="solid"><fgColor rgb="FF1F3864"/><bgColor indexed="64"/></patternFill></fill>',
    '<fill><patternFill patternType="solid"><fgColor rgb="FFEAF0F8"/><bgColor indexed="64"/></patternFill></fill>',
    '<fill><patternFill patternType="solid"><fgColor rgb="FFF5F7FA"/><bgColor indexed="64"/></patternFill></fill>',
    '</fills>',
    '<borders count="3">',
    '<border><left/><right/><top/><bottom/><diagonal/></border>',
    '<border><left/><right/><top style="thin"><color rgb="FFD6DEE9"/></top><bottom style="thin"><color rgb="FFD6DEE9"/></bottom><diagonal/></border>',
    '<border><left/><right/><top style="thin"><color rgb="FF1F3864"/></top><bottom style="thin"><color rgb="FF1F3864"/></bottom><diagonal/></border>',
    '</borders>',
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>',
    '<cellXfs count="10">',
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>',
    '<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf>',
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyBorder="1" applyAlignment="1"><alignment vertical="center"/></xf>',
    '<xf numFmtId="4" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>',
    '<xf numFmtId="165" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right" vertical="center"/></xf>',
    '<xf numFmtId="0" fontId="2" fillId="3" borderId="2" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/>',
    '<xf numFmtId="165" fontId="2" fillId="3" borderId="2" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right"/></xf>',
    '<xf numFmtId="0" fontId="3" fillId="0" borderId="0" xfId="0" applyFont="1"/>',
    '<xf numFmtId="0" fontId="4" fillId="0" borderId="0" xfId="0" applyFont="1"/>',
    '<xf numFmtId="4" fontId="2" fillId="3" borderId="2" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="right"/></xf>',
    '</cellXfs>',
    '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>',
    '</styleSheet>'
  ].join('');

  /* ------------------------------------------------------------------ sheet */
  function sheetXml(sheet) {
    var rows = sheet.rows || [];
    var columns = sheet.columns || [];
    var totalRows = {};
    (sheet.totalRows || []).forEach(function (i) {
      totalRows[i] = true;
    });
    var headerRows = sheet.headerRows == null ? 1 : sheet.headerRows;
    var maxCols = 0;
    rows.forEach(function (row) {
      if (row.length > maxCols) maxCols = row.length;
    });

    var xml = [];
    xml.push('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>');
    xml.push('<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">');
    xml.push('<sheetPr><outlinePr summaryBelow="1" summaryRight="1"/><pageSetUpPr fitToPage="1"/></sheetPr>');
    xml.push(
      '<dimension ref="A1:' + colName(Math.max(maxCols - 1, 0)) + Math.max(rows.length, 1) + '"/>'
    );
    xml.push('<sheetViews><sheetView workbookViewId="0"' + (sheet.rightToLeft ? ' rightToLeft="1"' : '') + '>');
    if (sheet.freezeRows) {
      xml.push(
        '<pane ySplit="' + sheet.freezeRows + '" topLeftCell="A' + (sheet.freezeRows + 1) +
        '" activePane="bottomLeft" state="frozen"/>'
      );
    }
    xml.push('</sheetView></sheetViews>');
    xml.push('<sheetFormatPr defaultRowHeight="16"/>');

    if (columns.length) {
      xml.push('<cols>');
      columns.forEach(function (width, i) {
        xml.push(
          '<col min="' + (i + 1) + '" max="' + (i + 1) + '" width="' +
          (typeof width === 'number' ? width : 12) + '" customWidth="1"/>'
        );
      });
      xml.push('</cols>');
    }

    xml.push('<sheetData>');
    rows.forEach(function (row, r) {
      var isHeader = r < headerRows;
      var isTotal = !!totalRows[r];
      var cells = [];
      for (var c = 0; c < row.length; c++) {
        var raw = row[c];
        var style = 0;
        if (isHeader) style = 1;
        else if (isTotal) style = 5;
        else style = 2;

        var value = raw;
        var type = null;
        if (raw && typeof raw === 'object' && !(raw instanceof Date)) {
          value = raw.v;
          type = raw.t || null;
          if (raw.s != null) style = raw.s;
        }
        if (value === null || value === undefined || value === '') {
          cells.push('<c r="' + colName(c) + (r + 1) + '" s="' + style + '"/>');
          continue;
        }
        var isNum = type === 'n' || (type !== 's' && typeof value === 'number' && isFinite(value));
        if (isNum) {
          if (!isHeader && !isTotal) style = Number.isInteger(value) ? 3 : 4;
          if (isTotal) style = Number.isInteger(value) ? 9 : 6;
          cells.push(
            '<c r="' + colName(c) + (r + 1) + '" s="' + style + '"><v>' + value + '</v></c>'
          );
        } else {
          cells.push(
            '<c r="' + colName(c) + (r + 1) + '" s="' + style + '" t="inlineStr"><is><t xml:space="preserve">' +
            esc(value) + '</t></is></c>'
          );
        }
      }
      xml.push('<row r="' + (r + 1) + '">' + cells.join('') + '</row>');
    });
    xml.push('</sheetData>');

    if (sheet.autoFilter && rows.length && headerRows > 0) {
      xml.push(
        '<autoFilter ref="A' + headerRows + ':' + colName(Math.max(maxCols - 1, 0)) + rows.length + '"/>'
      );
    }
    xml.push('<pageMargins left="0.4" right="0.4" top="0.5" bottom="0.5" header="0.3" footer="0.3"/>');
    xml.push('<pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="0"/>');
    xml.push('</worksheet>');
    return xml.join('');
  }

  /* ------------------------------------------------------------------ build */
  function build(sheets) {
    if (!Array.isArray(sheets) || !sheets.length) throw new Error('至少需要一个工作表');
    var used = {};
    var names = sheets.map(function (sheet) {
      return sanitizeSheetName(sheet.name, used);
    });

    var files = [];

    var contentTypes = [
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
      '<Default Extension="xml" ContentType="application/xml"/>',
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>',
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
    ];
    sheets.forEach(function (sheet, i) {
      contentTypes.push(
        '<Override PartName="/xl/worksheets/sheet' + (i + 1) +
        '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
      );
    });
    contentTypes.push(
      '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>',
      '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>',
      '</Types>'
    );

    files.push({
      name: '[Content_Types].xml',
      data: encoder.encode(contentTypes.join(''))
    });

    files.push({
      name: '_rels/.rels',
      data: encoder.encode(
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
        '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>' +
        '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>' +
        '</Relationships>'
      )
    });

    files.push({
      name: 'docProps/core.xml',
      data: encoder.encode(
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" ' +
        'xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" ' +
        'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">' +
        '<dc:creator>构件筛选汇总</dc:creator>' +
        '<dc:title>' + esc(sheets[0].title || names[0]) + '</dc:title>' +
        '<dcterms:created xsi:type="dcterms:W3CDTF">' + new Date().toISOString().replace(/\.\d+Z$/, 'Z') + '</dcterms:created>' +
        '</cp:coreProperties>'
      )
    });

    files.push({
      name: 'docProps/app.xml',
      data: encoder.encode(
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties">' +
        '<Application>构件筛选汇总</Application></Properties>'
      )
    });

    var workbook = [
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">',
      '<sheets>'
    ];
    names.forEach(function (name, i) {
      workbook.push('<sheet name="' + esc(name) + '" sheetId="' + (i + 1) + '" r:id="rId' + (i + 1) + '"/>');
    });
    workbook.push('</sheets></workbook>');

    files.push({ name: 'xl/workbook.xml', data: encoder.encode(workbook.join('')) });

    var rels = [
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    ];
    sheets.forEach(function (_, i) {
      rels.push(
        '<Relationship Id="rId' + (i + 1) +
        '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet' +
        (i + 1) + '.xml"/>'
      );
    });
    rels.push(
      '<Relationship Id="rId' + (sheets.length + 1) +
      '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
    );
    rels.push('</Relationships>');

    files.push({ name: 'xl/_rels/workbook.xml.rels', data: encoder.encode(rels.join('')) });
    files.push({ name: 'xl/styles.xml', data: encoder.encode(STYLES) });

    sheets.forEach(function (sheet, i) {
      files.push({
        name: 'xl/worksheets/sheet' + (i + 1) + '.xml',
        data: encoder.encode(sheetXml(sheet))
      });
    });

    return zipStore(files);
  }

  /* ------------------------------------------------------------------- csv */
  function csv(rows, options) {
    options = options || {};
    var delimiter = options.delimiter || ',';
    return rows
      .map(function (row) {
        return row
          .map(function (value) {
            if (value === null || value === undefined) return '';
            var text = String(value);
            if (/[",\r\n]/.test(text)) return '"' + text.replace(/"/g, '""') + '"';
            return text;
          })
          .join(delimiter);
      })
      .join('\r\n');
  }

  global.XlsxLite = { build: build, csv: csv };
})(typeof window !== 'undefined' ? window : globalThis);
