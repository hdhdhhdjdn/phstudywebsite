/* 错题站 · 应用逻辑
 * 依赖：MiniZip（js/zip.js）、DB（js/DataStore.js）、SEED（js/seed.js）
 */
(function () {
  'use strict';

  // 全局错误捕获：把出错文件/行号显示出来（诊断用）
  window.addEventListener('error', function (ev) {
    try {
      var where = String(ev.filename || '').split('/').pop() + ':' + ev.lineno + ':' + ev.colno;
      var msg = '脚本错误 ' + (ev.message || '') + ' @' + where;
      if (window.console) console.error(msg, ev.error);
      if (typeof toast === 'function') toast(msg, 'err');
    } catch (e) {}
  });
  window.addEventListener('unhandledrejection', function (ev) {
    try {
      var r = ev.reason || {};
      var msg = '异步错误 ' + (r.stack || r.message || String(r));
      if (window.console) console.error(msg, r);
      if (typeof toast === 'function') toast(msg.slice(0, 240), 'err');
    } catch (e) {}
  });

  // ======================= 常量 =======================
  var SUBJECTS = [
    '数学 AA', '数学 AI', '物理', '化学', '生物',
    '经济', '商业管理', '历史', '地理', '哲学',
    '中文 A', '英语 A', '英语 B', 'TOK', '其他'
  ];

  function subjectClass(subject) {
    var s = String(subject || '');
    if (/化学/.test(s)) return 's-chem';
    if (/物理/.test(s)) return 's-phys';
    if (/数学/.test(s)) return 's-math';
    if (/生物/.test(s)) return 's-bio';
    if (/计算机/.test(s)) return 's-cs';
    if (/经济|商业|心理|历史|地理|政治|哲学|环境|TOK|EE/.test(s)) return 's-hum';
    if (/艺术|音乐|戏剧/.test(s)) return 's-art';
    if (/中文|英语|法语|西班牙语|语言/.test(s)) return 's-lang';
    return 's-other';
  }
  var CAUSES = [
    { k: 'K', label: 'K 知识' },
    { k: 'M', label: 'M 方法' },
    { k: 'C', label: 'C 计算' },
    { k: 'E', label: 'E 表达/审题' }
  ];
  var STATUSES = [
    { k: 'new', label: '未掌握' },
    { k: 'reviewing', label: '复习中' },
    { k: 'mastered', label: '已掌握' }
  ];

  // ======================= 状态 =======================
  var DataStore = null; // 离线 = IndexedDB，云端 = Cloud.store

  var state = {
    items: [],
    topics: [],
    inbox: [],
    submissions: [],
    progress: {},
    answerImages: {},
    formulaTarget: null,
    transcribing: {},
    fqTab: 'num',
    fqHistory: [],
    cloud: false,
    me: null,
    tab: 'home',
    homeOpen: { math: true },
    groupMode: false,
    filters: { subject: '', topic: '', cause: '', status: '', q: '' },
    editing: null,
    editingTopic: null,
    review: { queue: [], idx: 0, revealed: false, done: 0, again: 0 },
    imageUrls: {}
  };

  // ======================= 工具 =======================
  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function pad(n) { return n < 10 ? '0' + n : '' + n; }
  function todayISO() {
    var d = new Date();
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }
  function addDays(iso, n) {
    var d = new Date(iso + 'T00:00:00');
    d.setDate(d.getDate() + n);
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }
  function uid() { return 'x' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function toast(msg, type) {
    var el = $('#toast');
    el.textContent = msg;
    el.className = 'toast ' + (type || '');
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { el.className = 'toast hidden'; }, 2400);
  }
  function byId(arr, key, val) {
    for (var i = 0; i < arr.length; i++) if (arr[i][key] === val) return arr[i];
    return null;
  }
  function statusLabel(k) {
    var s = byId(STATUSES, 'k', k);
    return s ? s.label : (k || '');
  }
  function causeLabel(k) {
    var c = byId(CAUSES, 'k', k);
    return c ? c.label : k;
  }
  function topicById(id) { return byId(state.topics, 'id', id); }  // ---------- 每账号独立的题目进度（状态/复习计划） ----------
  function progressOf(itemId) {
    var p = state.progress[itemId];
    if (!p) return null;
    if (state.cloud && state.me && p.ownerId && p.ownerId !== state.me.id) return null;
    return p;
  }
  function statusOf(itemId) {
    var p = progressOf(itemId);
    return (p && p.status) || 'new';
  }
  function reviewOf(itemId) {
    var p = progressOf(itemId);
    return (p && p.review) || { due: '', interval: 0, ease: 2.5, reps: 0 };
  }
  function saveProgress(itemId, patch) {
    var p = progressOf(itemId);
    if (!p) {
      p = {
        id: 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7),
        itemId: itemId,
        status: 'new',
        review: { due: todayISO(), interval: 0, ease: 2.5, reps: 0 }
      };
    }
    Object.assign(p, patch || {});
    p.updatedAt = new Date().toISOString();
    state.progress[itemId] = p;
    return DataStore.put('progress', p).then(function (saved) {
      if (saved && saved.id) state.progress[itemId] = saved;
      return saved;
    }).catch(function (e) {
      console.warn('进度保存失败', e);
      return p;
    });
  }

  // ---------- 数学公式渲染（LaTeX 子集，自研解析） ----------
  var MATH_GREEK = {
    alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', Delta: 'Δ', epsilon: 'ε',
    theta: 'θ', lambda: 'λ', mu: 'μ', pi: 'π', rho: 'ρ', sigma: 'σ', Sigma: 'Σ',
    tau: 'τ', phi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω', Omega: 'Ω'
  };
  var MATH_SYMBOLS = {
    times: '×', div: '÷', cdot: '·', pm: '±', mp: '∓', le: '≤', leq: '≤',
    ge: '≥', geq: '≥', ne: '≠', neq: '≠', approx: '≈', equiv: '≡',
    to: '→', rightarrow: '→', leftarrow: '←', Rightarrow: '⇒',
    infty: '∞', degree: '°', angle: '∠', triangle: '△', sum: '∑', int: '∫',
    propto: '∝', perp: '⊥', parallel: '∥', sin: 'sin', cos: 'cos', tan: 'tan',
    log: 'log', ln: 'ln', lim: 'lim'
  };

  function readBraceGroup(s, i) {
    if (s[i] !== '{') return null;
    var depth = 0;
    for (var j = i; j < s.length; j++) {
      if (s[j] === '{') depth++;
      else if (s[j] === '}') {
        depth--;
        if (depth === 0) return { content: s.slice(i + 1, j), end: j + 1 };
      }
    }
    return null;
  }

  // 把 \frac{a}{b}（含嵌套、允许漏写反斜杠）转成 HTML 分数
  function convertFracs(s) {
    var guard = 0;
    while (guard++ < 200) {
      var re = /\\?[dt]?frac\s*\{/g;
      var m;
      var hit = null;
      while ((m = re.exec(s))) {
        var bracePos = m.index + m[0].length - 1;
        var g1 = readBraceGroup(s, bracePos);
        if (!g1) continue;
        var g2 = readBraceGroup(s, g1.end);
        if (!g2) continue;
        hit = { start: m.index, end: g2.end, num: g1.content, den: g2.content };
        break;
      }
      if (!hit) break;
      s = s.slice(0, hit.start) +
        '<span class="frac"><span class="num">' + hit.num + '</span><span class="den">' + hit.den + '</span></span>' +
        s.slice(hit.end);
    }
    return s;
  }

  function convertSqrt(s) {
    var guard = 0;
    while (guard++ < 100) {
      var m = /\\sqrt\s*\{/.exec(s);
      if (!m) break;
      var bracePos = m.index + m[0].length - 1;
      var g = readBraceGroup(s, bracePos);
      if (!g) break;
      s = s.slice(0, m.index) +
        '<span class="sqrt">√<span class="radicand">' + g.content + '</span></span>' +
        s.slice(g.end);
    }
    return s;
  }

  function latexToHTML(src) {
    var s = String(src || '');
    s = convertFracs(s);
    s = convertSqrt(s);
    s = s.replace(/\^\{([^{}]*)\}/g, '<sup>$1</sup>');
    s = s.replace(/\^([0-9a-zA-Z+\-])/g, '<sup>$1</sup>');
    s = s.replace(/_\{([^{}]*)\}/g, '<sub>$1</sub>');
    s = s.replace(/_([0-9a-zA-Z+\-])/g, '<sub>$1</sub>');
    // 斜杠分数 → 竖式分数（如 -4r/5、3/5、r/3；跳过日期和网址）
    s = s.replace(/(^|[\s(（=+\-−×·,，;；:：])(-?)(\d*[A-Za-z]?[A-Za-z0-9]*)\s*\/\s*(\d+|[A-Za-z])(?=$|[\s)）+\-−×·,，;；。.!?]|$)/g, function (m, pre, sign, num, den) {
      if (/^\d{4}$/.test(num) && /^\d{1,2}$/.test(den)) return m;
      if (!num) return m;
      return pre + '<span class="frac"><span class="num">' + sign + num + '</span><span class="den">' + den + '</span></span>';
    });
    s = s.replace(/\\([a-zA-Z]+)/g, function (m, name) {
      if (MATH_SYMBOLS[name]) return MATH_SYMBOLS[name];
      if (MATH_GREEK[name]) return MATH_GREEK[name];
      return name;
    });
    s = s.replace(/\\left|\\right|\\big[glr]?|\\Big[glr]?|\\displaystyle/g, '');
    s = s.replace(/\\\\/g, ' ');
    s = s.replace(/\\([{}%$&_#])/g, '$1');
    s = s.replace(/[ \t]+/g, ' ');
    s = formatPlainMath(s);
    s = s.replace(/\n/g, '<br>');
    return s.trim();
  }

  // 把文本里的 $...$ / $$...$$ 数学段渲染成公式，其余按普通文本
  // 化学式下标：H2O2 -> H₂O₂，KMnO4 -> KMnO₄（仅识别元素符号组合，避免误伤 G11 之类）
  var CHEM_ELEMENTS = ('H He Li Be B C N O F Ne Na Mg Al Si P S Cl Ar K Ca Sc Ti V Cr Mn Fe Co Ni Cu Zn ' +
    'Ga Ge As Se Br Kr Rb Sr Y Zr Nb Mo Tc Ru Rh Pd Ag Cd In Sn Sb Te I Xe Cs Ba La Ce Pt Au Hg Pb Bi ' +
    'Ra Ac Th U W Re Os Ir Ta Hf').split(' ');
  // 化学式：支持括号基团，如 Mg(OH)2、Ca(NO3)2、H2O2、KMnO4
  var CHEM_RE = /(?:[A-Z][a-z]?\d*|\((?:[A-Z][a-z]?\d*)+\)\d*)+/g;
  function formatChem(str) {
    return String(str).replace(CHEM_RE, function (m) {
      if (!/[0-9]/.test(m) || m.length < 2) return m;
      var syms = m.match(/[A-Z][a-z]?/g) || [];
      for (var i = 0; i < syms.length; i++) {
        if (CHEM_ELEMENTS.indexOf(syms[i]) < 0) return m;
      }
      // 排除 P1 / S1 这种试卷题号：单个元素符号 + 数字 1
      if (syms.length === 1 && syms[0].length === 1 && /^[A-Z][a-z]?1$/.test(m)) return m;
      return m.replace(/([A-Z][a-z]?|[)])(\d+)/g, function (all, head, digits) {
        return head + '<sub>' + digits + '</sub>';
      });
    });
  }
  // 单位指数：dm-3 -> dm³ 的负指数，支持 moldm-3h-1
  function formatUnits(str) {
    return String(str).replace(/(?<![A-Za-z])([A-Za-z]{1,8})-([0-9]+)(?![0-9])/g, '$1<sup>-$2</sup>');
  }
  // 普通数学写法：x^2 -> x²，x/y -> 分数，x_1 -> x₁
  function formatMathShortcuts(str) {
    var t = String(str);
    t = t.replace(/([A-Za-z0-9\)\]\u03b1-\u03c9])\^\{([^{}]+)\}/g, '$1<sup>$2</sup>');
    t = t.replace(/([A-Za-z0-9\)\]\u03b1-\u03c9])\^([A-Za-z0-9+\-]+)/g, '$1<sup>$2</sup>');
    t = t.replace(/([A-Za-z0-9\)\]\u03b1-\u03c9])_\{([^{}]+)\}/g, '$1<sub>$2</sub>');
    t = t.replace(/([A-Za-z0-9\)\]\u03b1-\u03c9])_([A-Za-z0-9]+)/g, '$1<sub>$2</sub>');
    t = t.replace(/(?<![A-Za-z0-9/])([A-Za-z]\d*|\d+[A-Za-z]?)\s*\/\s*([A-Za-z]\d*|\d+)(?![A-Za-z0-9/])/g, function (m, a, b) {
      if (!/[A-Za-z]/.test(a + b)) return m;      // 纯数字（如 4/8）不当分数
      if (a.length > 12 || b.length > 12) return m;
      return '<span class="frac"><span class="fnum">' + a + '</span><span class="fden">' + b + '</span></span>';
    });
    return t;
  }

  // Unicode 上下标 → 真正的 <sup>/<sub>（OCR 常见：ω₀、mr²、10⁻¹⁹）
  var UNI_SUP = { '⁰':'0','¹':'1','²':'2','³':'3','⁴':'4','⁵':'5','⁶':'6','⁷':'7','⁸':'8','⁹':'9','⁺':'+','⁻':'−','⁼':'=','⁽':'(','⁾':')','ⁿ':'n' };
  var UNI_SUB = { '₀':'0','₁':'1','₂':'2','₃':'3','₄':'4','₅':'5','₆':'6','₇':'7','₈':'8','₉':'9','₊':'+','₋':'−','₌':'=','₍':'(','₎':')' };
  function formatUnicodeScripts(str) {
    var t = String(str);
    t = t.replace(/[\u2070\u00b9\u00b2\u00b3\u2074-\u207f]+/g, function (m) {
      var out = '';
      for (var i = 0; i < m.length; i++) out += (UNI_SUP[m[i]] || m[i]);
      return '<sup>' + out + '</sup>';
    });
    t = t.replace(/[\u2080-\u209f]+/g, function (m) {
      var out = '';
      for (var i = 0; i < m.length; i++) out += (UNI_SUB[m[i]] || m[i]);
      return '<sub>' + out + '</sub>';
    });
    return t;
  }

  function formatPlainMath(str) {
    return formatUnits(formatChem(formatMathShortcuts(formatUnicodeScripts(String(str)))));
  }

  // 渲染失败时回退成原文，绝不显示 undefined
  function safeMathHTML(text) {
    var html = '';
    try { html = renderMathText(text); } catch (e) { html = ''; }
    if (html == null || html === '' || html === 'undefined' || html === 'null') {
      html = esc(String(text == null ? '' : text));
    }
    return html;
  }

    function renderTextWithTables(text) {
    var lines = String(text || '').split('\n');
    var out = '', buf = [];
    function flush() { if (buf.length) { out += renderMathText(buf.join('\n')); buf = []; } }
    var i = 0;
    while (i < lines.length) {
      if (/^\s*\|.*\|\s*$/.test(lines[i])) {
        var rows = [];
        while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) { rows.push(lines[i]); i++; }
        flush();
        var parsed = rows.map(function (r) { return r.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(function (c) { return c.trim(); }); }).filter(function (cells) { return !cells.every(function (c) { return /^:?-{2,}:?$/.test(c); }); });
        out += '<div class="md-table-wrap"><table class="md-table">';
        parsed.forEach(function (cells, ri) {
          var tag = ri === 0 ? 'th' : 'td';
          out += '<tr>' + cells.map(function (cell) { return '<' + tag + '>' + renderMathText(cell) + '</' + tag + '>'; }).join('') + '</tr>';
        });
        out += '</table></div>';
        continue;
      }
      buf.push(lines[i]); i++;
    }
    flush();
    return out;
  }

function renderMathText(text) {
    var text0 = String(text == null ? '' : text).replace(/\r\n/g, '\n');
    var __curDollar = false;
    if (/\$(?=\s*\d)/.test(text0)) { text0 = text0.replace(/\$(?=\s*\d)/g, '\u0001'); __curDollar = true; }
    if (text0.indexOf('\n') >= 0 && /(^|\n)\s*\|.*\|\s*(\n|$)/.test(text0)) { var __rt = renderTextWithTables(text0); return __curDollar ? __rt.split('\u0001').join('$') : __rt; }
    var hasKatex = !!(typeof window !== 'undefined' && window.katex && typeof window.katex.renderToString === 'function');

    // 没有 $ 定界符（旧数据）：整段用自研渲染器（能同时处理中文和裸 LaTeX）
    if (text0.indexOf('$') < 0) {
      var __r0 = '<span class="math-inline">' + latexToHTML(esc(text0)) + '</span>';
      return __curDollar ? __r0.split('\u0001').join('$') : __r0;
    }

    var out = '';
    var i = 0;
    while (i < text0.length) {
      var j = text0.indexOf('$', i);
      if (j < 0) { out += escPlain(text0.slice(i)); break; }
      out += escPlain(text0.slice(i, j));
      var display = text0[j + 1] === '$';
      var close = text0.indexOf(display ? '$$' : '$', j + (display ? 2 : 1));
      if (close < 0) { out += escPlain(text0.slice(j)); break; }
      var expr = text0.slice(j + (display ? 2 : 1), close);
      if (hasKatex) {
        try {
          out += window.katex.renderToString(expr, { throwOnError: false, displayMode: !!display, strict: false });
        } catch (e) {
          out += '<span class="math-inline">' + latexToHTML(esc(expr)) + '</span>';
        }
      } else {
        out += '<span class="math-inline">' + latexToHTML(esc(expr)) + '</span>';
      }
      i = close + (display ? 2 : 1);
    }
    if (__curDollar) out = out.split('\u0001').join('$');
    return out;
  }

  function escPlain(txt) {
    var s = esc(String(txt))
      .replace(/\\\(/g, '').replace(/\\\)/g, '')
      .replace(/\r\n/g, '\n');
    // 题干被压成一段时，按选项自动断行（A (… B (… C (… D (…）
    if (s.indexOf('\n') < 0 && /\s[A-D]\s?\(/.test(s)) {
      s = s.replace(/\s+(?=[A-D]\s?\()/g, '\n');
    }
    s = formatPlainMath(s);
    return s.replace(/\n/g, '<br>');
  }

  function topicName(id) {
    var t = topicById(id);
    return t ? t.name : id;
  }
  function showBanner(msg) {
    var b = $('#storage-warn');
    if (!b) return;
    b.textContent = msg;
    b.classList.remove('hidden');
    // 8 秒后自动隐藏，避免挡住页面内容
    if (showBanner._t) clearTimeout(showBanner._t);
    showBanner._t = setTimeout(function () { b.classList.add('hidden'); }, 8000);
  }

  // ======================= 图片 =======================
  function getImageUrl(id) {
    if (state.imageUrls[id]) return Promise.resolve(state.imageUrls[id]);
    return DataStore.get('images', id).then(function (rec) {
      if (!rec || !rec.blob) return null;
      var url = URL.createObjectURL(rec.blob);
      state.imageUrls[id] = url;
      return url;
    }).catch(function () { return null; });
  }
  function revokeImage(id) {
    if (state.imageUrls[id]) {
      URL.revokeObjectURL(state.imageUrls[id]);
      delete state.imageUrls[id];
    }
  }
  function hydrateImages(container) {
    $$('img[data-img]', container).forEach(function (img) {
      var id = img.getAttribute('data-img');
      img.onerror = function () {
        img.removeAttribute('data-img');
        img.classList.add('img-missing');
        img.alt = '图片已丢失（点击「编辑」重新上传）';
        var wrap = img.parentNode;
        if (wrap && wrap.classList) wrap.classList.add('thumb-broken');
      };
      getImageUrl(id).then(function (url) {
        if (!url) {
          img.removeAttribute('data-img');
          img.classList.add('img-missing');
          img.alt = '图片已丢失（点击「编辑」重新上传）';
          var wrap2 = img.parentNode;
          if (wrap2 && wrap2.classList) wrap2.classList.add('thumb-broken');
          return;
        }
        img.src = url;
      });
    });
  }
  function compressImage(file) {
    return new Promise(function (resolve) {
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () {
        var max = 2400;
        var w = img.naturalWidth || 1200;
        var h = img.naturalHeight || 900;
        var scale = Math.min(1, max / Math.max(w, h));
        var cw = Math.max(1, Math.round(w * scale));
        var ch = Math.max(1, Math.round(h * scale));
        var canvas = document.createElement('canvas');
        canvas.width = cw;
        canvas.height = ch;
        var ctx = canvas.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, cw, ch);
        ctx.drawImage(img, 0, 0, cw, ch);
        URL.revokeObjectURL(url);
        if (canvas.toBlob) {
          canvas.toBlob(function (blob) { resolve(blob || file); }, 'image/jpeg', 0.82);
        } else {
          resolve(file);
        }
      };
      img.onerror = function () { URL.revokeObjectURL(url); resolve(file); };
      img.src = url;
    });
  }

  // ======================= 初始化 =======================
  function init() {
    fillStaticSelects();
    bindEvents();

    var cloud = (typeof Cloud !== 'undefined') ? Cloud : null;
    var detect = cloud ? cloud.detect() : Promise.resolve(false);

    detect.then(function (isCloud) {
      state.cloud = !!isCloud;
      if (!state.cloud) {
        DataStore = DB;
        $$('.cloud-only').forEach(function (el) { el.classList.add('hidden'); });
        checkStorage();
        return bootData();
      }
      return cloud.me().then(function (user) {
        state.me = user;
        DataStore = cloud.store;
        setupCloudUI();
        return bootData();
      }, function () {
        location.href = 'login.html';
      });
    }).catch(function (e) {
      console.error(e);
      showBanner('启动失败：' + (e && e.message ? e.message : e));
      renderCurrent();
    });
  }

  function restoreMissingImages() {
    if (!state.items || !state.items.length) return;
    state.items.forEach(function (it) {
      if (!(it.imageIds || []).length && (it.prevImageIds || []).length) {
        it.imageIds = it.prevImageIds.slice();
        it.prevImageIds = [];
        it.updatedAt = new Date().toISOString();
        DataStore.put('items', it).catch(function () {});
      }
    });
  }

  function applyCollections(payload) {
    state.items = (payload && payload.items) || [];
    state.topics = (payload && payload.topics) || [];
    state.inbox = (payload && payload.inbox) || [];
    state.submissions = (payload && payload.submissions) || [];
    state.progress = {};
    ((payload && payload.progress) || []).forEach(function (p) {
      if (!p || !p.itemId) return;
      var old = state.progress[p.itemId];
      if (!old || String(p.updatedAt || '') >= String(old.updatedAt || '')) state.progress[p.itemId] = p;
    });
  }

  function afterBoot() {
    if (!state._imgRestored) { state._imgRestored = true; setTimeout(restoreMissingImages, 800); }
    rebuildFilters();
    refreshReviewCounts();
    renderCurrent();
  }

  function bootData() {
    // 云端：一次请求拿全部数据（快很多）
    if (state.cloud && typeof Cloud !== 'undefined' && typeof Cloud.bootstrap === 'function') {
      return Cloud.bootstrap().then(function (res) {
        if (res && res.me) state.me = res.me;
        applyCollections(res || {});
        return null;
      }).then(afterBoot).catch(function (e) {
        console.error(e);
        showBanner('数据加载失败：' + (e && e.message ? e.message : e));
        renderCurrent();
      });
    }
    return DataStore.getAll('items').then(function (items) {
      return DataStore.getAll('topics').then(function (topics) {
        return DataStore.getAll('inbox').then(function (inbox) {
          return DataStore.getAll('submissions').then(function (subs) {
            return DataStore.getAll('progress').then(function (progress) {
              state.items = items || [];
              state.topics = topics || [];
              state.inbox = inbox || [];
              state.submissions = subs || [];
              state.progress = {};
              (progress || []).forEach(function (p) {
                if (!p || !p.itemId) return;
                var old = state.progress[p.itemId];
                if (!old || String(p.updatedAt || '') >= String(old.updatedAt || '')) state.progress[p.itemId] = p;
              });
              return state.cloud ? null : firstRun();
            });
          });
        });
      });
    }).then(afterBoot).catch(function (e) {
      console.error(e);
      showBanner('数据加载失败：' + (e && e.message ? e.message : e) + '（请使用 Chrome / Edge 打开）');
      renderCurrent();
    });
  }

  function setupCloudUI() {
    var area = $('#user-area');
    if (area) area.classList.remove('hidden');
    var nameEl = $('#user-name');
    if (nameEl && state.me) {
      nameEl.textContent = (state.me.displayName || state.me.username) +
        (state.me.role === 'admin' ? ' · 管理员' : '');
    }
    var up = $('#inbox-uploader');
    if (up) up.classList.add('hidden');
    var isAdmin = !!(state.me && state.me.role === 'admin');
    $$('.cloud-admin-only').forEach(function (el) { el.classList.toggle('hidden', !isAdmin); });
    $$('.cloud-hide').forEach(function (el) { el.classList.add('hidden'); });
    var st = $('#storage-status');
    if (st) {
      var extra = '';
      if (Cloud.health && Cloud.health.serverless) {
        extra = '（Vercel 模式：数据存储 ' + (Cloud.health.storage || '?') + '，图片 ' + (Cloud.health.blob || '?') + '）';
        if (Cloud.health.storage === 'memory') extra += ' ⚠️ 未连接 KV，数据会丢！';
      }
      st.textContent = '云端模式：数据保存在班级服务器，所有人共享题库。' + extra;
    }
    var banner = $('#storage-warn');
    if (banner) banner.classList.add('hidden');
  }

  function firstRun() {
    return DataStore.get('meta', 'seeded').then(function (m) {
      if (m) return;
      if (state.items.length || state.topics.length) {
        return DataStore.put('meta', { key: 'seeded', value: true });
      }
      return applySeed(true);
    });
  }

  function applySeed(silent) {
    var items = clone(SEED.items || []);
    var topics = clone(SEED.topics || []);
    var known = {};
    state.topics.forEach(function (t) { known[t.id] = true; });
    var newTopics = topics.filter(function (t) { return !known[t.id]; });
    state.topics = state.topics.concat(newTopics);
    var newItems = items.filter(function (it) { return !byId(state.items, 'id', it.id); });
    state.items = state.items.concat(newItems);
    return Promise.all([
      DataStore.putMany('topics', newTopics),
      DataStore.putMany('items', newItems),
      DataStore.put('meta', { key: 'seeded', value: true })
    ]).then(function () {
      if (!silent) toast('已载入示例：' + newItems.length + ' 道错题、' + newTopics.length + ' 个知识点', 'ok');
    });
  }

  function checkStorage() {
    if (!DataStore.available()) {
      showBanner('⚠ 当前浏览器不支持 IndexedDB，数据无法保存。请用 Edge / Chrome 打开；' +
        '若仍不行，请双击同目录下的「启动（本地服务）.cmd」，用 http://localhost:8765 打开。');
      var st = $('#storage-status');
      if (st) st.textContent = '不可用：浏览器不支持 IndexedDB';
      return;
    }
    DataStore.open().then(function () {
      $('#storage-status').textContent = '正常：IndexedDB 可用，数据保存在本机浏览器中。';
    }).catch(function (e) {
      showBanner('⚠ 数据库打开失败：' + (e && e.message ? e.message : e) +
        '。如果是从本地文件直接打开的，请改用同目录的「启动（本地服务）.cmd」。');
      $('#storage-status').textContent = '异常：' + (e && e.message ? e.message : e);
    });
  }

  // ======================= 选择框 =======================
  function optionHTML(value, label, selected) {
    return '<option value="' + esc(value) + '"' + (selected ? ' selected' : '') + '>' + esc(label) + '</option>';
  }

  function fillStaticSelects() {
    var subj = SUBJECTS.map(function (s) { return optionHTML(s, s); }).join('');
    ['#e-subject', '#t-subject', '#inbox-subject', '#f-subject', '#s-subject'].forEach(function (sel) {
      var el = $(sel);
      if (el && !el.options.length) el.innerHTML = subj;
    });
    var st = STATUSES.map(function (s) { return optionHTML(s.k, s.label); }).join('');
    var el = $('#e-status');
    if (el) el.innerHTML = st;
  }

  function rebuildFilters() {
    var f = state.filters;

    var subjSel = $('#f-subject');
    var cur = f.subject;
    subjSel.innerHTML = '<option value="">全部科目</option>' + SUBJECTS.map(function (s) {
      return optionHTML(s, s, s === cur);
    }).join('');
    f.subject = subjSel.value;
    if (f.subject !== cur) subjSel.value = cur;

    var topicSel = $('#f-topic');
    var tc = f.topic;
    topicSel.innerHTML = '<option value="">全部知识点</option>' + state.topics.map(function (t) {
      return optionHTML(t.id, t.subject + ' · ' + t.name, t.id === tc);
    }).join('');
    if (tc && topicSel.value !== tc) topicSel.value = '';

    var causeSel = $('#f-cause');
    var cc = f.cause;
    causeSel.innerHTML = '<option value="">全部错因</option>' + CAUSES.map(function (c) {
      return optionHTML(c.k, c.label, c.k === cc);
    }).join('');
    if (causeSel.value !== cc) causeSel.value = cc;

    var statusSel = $('#f-status');
    var sc = f.status;
    statusSel.innerHTML = '<option value="">全部状态</option>' + STATUSES.map(function (s) {
      return optionHTML(s.k, s.label, s.k === sc);
    }).join('');
    if (statusSel.value !== sc) statusSel.value = sc;

    var sSubj = $('#s-subject');
    var sCur = sSubj.value || '';
    sSubj.innerHTML = '<option value="">全部科目</option>' + SUBJECTS.map(function (s) {
      return optionHTML(s, s, s === sCur);
    }).join('');

    var dl = $('#topic-suggestions');
    dl.innerHTML = state.topics.map(function (t) {
      return '<option value="' + esc(t.name) + '">' + esc(t.subject) + '</option>';
    }).join('');
  }

  // ======================= 选项卡 =======================
  function showTab(name) {
    state.tab = name;
    try { var __um = $('#user-menu'); if (__um) __um.classList.add('hidden'); } catch (e) {}
    var __navName = name === 'browse' ? 'home' : name;
    $$('.tab').forEach(function (b) { b.classList.toggle('active', b.getAttribute('data-tab') === __navName); });
    $$('.panel').forEach(function (p) { p.classList.toggle('hidden', p.id !== 'panel-' + name); });
    renderCurrent();
    try { renderCrumb(); } catch (e) {}
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  // ======================= 首页 =======================
  var HOME_GROUPS = [
    { id: 'math', title: 'IB Mathematics 数学', color: '#29a4e8', subjects: ['数学 AA', '数学 AI'], icons: ['∫', 'Σ'] },
    { id: 'science', title: 'IB Sciences 科学', color: '#2c3e63', subjects: ['物理', '化学', '生物'], icons: ['⚛', '⚗', '🧬'] },
    { id: 'society', title: 'IB Individuals & Societies 社会', color: '#c2452e', subjects: ['经济', '商业管理', '历史', '地理', '哲学'], icons: ['💼', '📊', '🌿', '🧠', '🏛'] }
  ];;

  function renderHome() {
    var box = $('#home-groups');
    if (!box) return;
    var items = state.items || [];
    $('#home-total').textContent = items.length;
    var todo = items.filter(function (it) { return statusOf(it.id) !== 'mastered'; }).length;
    $('#home-todo').textContent = todo;

    var html = '';
    HOME_GROUPS.forEach(function (g) {
      var subs = g.subjects.filter(function (s) { return SUBJECTS.indexOf(s) >= 0; });
      var n = items.filter(function (it) { return subs.indexOf(it.subject) >= 0; }).length;
      var open = !!(state.homeOpen && state.homeOpen[g.id]);
      html += '<div class="hg' + (open ? ' open' : '') + '" style="--hgc:' + g.color + '">' +
        '<div class="hg-head" data-action="home-toggle" data-group="' + g.id + '">' +
          '<span class="hg-chev">' + (open ? '⌃' : '⌄') + '</span>' +
          '<span class="hg-title">' + esc(g.title) + '</span>' +
          '<span class="hg-count">' + n + ' 题</span>' +
          '<span class="hg-icons">' + g.icons.map(function (ic) { return '<span class="hg-icon">' + ic + '</span>'; }).join('') + '</span>' +
        '</div>';
      if (open) {
        html += '<div class="hg-body">' + subs.map(function (s) {
          var c = items.filter(function (it) { return it.subject === s; }).length;
          var t = items.filter(function (it) { return it.subject === s && statusOf(it.id) !== 'mastered'; }).length;
          return '<button type="button" class="hg-card" data-action="home-subject" data-subject="' + esc(s) + '">' +
            '<span class="hg-card-name">' + esc(s) + '</span>' +
            '<span class="hg-card-meta">' + c + ' 题 · 未掌握 ' + t + '</span>' +
            '<span class="hg-card-go">›</span>' +
          '</button>';
        }).join('') + '</div>';
      }
      html += '</div>';
    });
    box.innerHTML = html;
  }


  // ======================= 物理：大纲 / 题目列表 / 题目详情 =======================
  var PHYS_OUTLINE = [
    { code: 'A', kicker: 'Theme A', title: 'Space, Time, and Motion', subs: [
      { code: 'A.1', name: 'A.1 – Kinematics', desc: 'Displacement, Velocity, Acceleration, Uniform Acceleration Equations, Projectile Motion' },
      { code: 'A.2', name: 'A.2 – Forces & Momentum', desc: 'Forces, Free-Body Diagrams, Newton\'s Laws, Friction, Equilibrium, Momentum, Impulse, Collisions, Circular Motion' },
      { code: 'A.3', name: 'A.3 – Work, Energy, and Power', desc: 'Work, Kinetic Energy, Gravitational and Elastic Potential Energy, Power, Conservation of Energy, Efficiency' },
      { code: 'A.4', name: 'A.4 – Rotational Mechanics', desc: 'Torque, Angular Speed, Angular Acceleration, Moment of Inertia, Angular Momentum, Rotational Kinetic Energy' },
      { code: 'A.5', name: 'A.5 – Special Relativity', desc: 'Reference Frames, Galilean Relativity, Special Relativity, Lorentz Transformations, Space-Time Diagrams, Simultaneity' }
    ] },
    { code: 'B', kicker: 'Theme B', title: 'The Particulate Nature of Matter', subs: [
      { code: 'B.1', name: 'B.1 – Thermal Energy Transfers', desc: 'Conduction, Convection, Radiation, Specific Heat Capacity, Latent Heat, Phase Changes' },
      { code: 'B.2', name: 'B.2 – Greenhouse Effect', desc: 'Greenhouse Effect, Greenhouse Gases, Energy Balance, Global Warming' },
      { code: 'B.3', name: 'B.3 – Ideal Gas Model', desc: 'Ideal Gas Law, Boyle\'s Law, Charles\'s Law, Kinetic Theory, Pressure' },
      { code: 'B.4', name: 'B.4 – Thermodynamics', desc: 'First Law of Thermodynamics, Second Law, Entropy, Heat Engines, Thermodynamic Cycles' },
      { code: 'B.5', name: 'B.5 – Electric Circuits', desc: 'Electric Current, Ohm\'s Law, Resistance, Series & Parallel Circuits, Electric Power' }
    ] },
    { code: 'C', kicker: 'Theme C', title: 'Wave Behaviour', subs: [
      { code: 'C.1', name: 'C.1 – Simple Harmonic Motion', desc: 'Simple Harmonic Motion, Period, Frequency, Amplitude, Simple Pendulum, Mass-Spring System, Energy Changes, Graphs of SHM' },
      { code: 'C.2', name: 'C.2 – Travelling Waves', desc: 'Transverse Waves, Longitudinal Waves, Sound Waves, Electromagnetic Waves, Wave Equation' },
      { code: 'C.3', name: 'C.3 – Refraction, Diffraction, Superposition, and Interference', desc: 'Reflection, Diffraction, Snell\'s Law, Superposition, Single-Slit, Two-Source & Multi-Slit Diffraction and Interference' },
      { code: 'C.4', name: 'C.4 – Standing Waves & Resonance', desc: 'Standing Waves, Vibrating Strings, Vibrating Air Columns, Resonance, Damping' },
      { code: 'C.5', name: 'C.5 – Doppler Effect', desc: 'Moving Source & Moving Observer Doppler Effects' }
    ] },
    { code: 'D', kicker: 'Theme D', title: 'Fields', subs: [
      { code: 'D.1', name: 'D.1 – Gravitational Fields & Potential', desc: 'Newton\'s Law of Gravitation, Gravitational Field Strength, Gravitational Potential, Orbits, Escape Velocity' },
      { code: 'D.2', name: 'D.2 – Electromagnetic Fields & Potential', desc: 'Coulomb\'s Law, Electric Field, Electric Potential, Magnetic Field, Magnetic Force' },
      { code: 'D.3', name: 'D.3 – Motion in Electromagnetic Fields', desc: 'Charged Particles in Fields, Millikan\'s Experiment, Hall Effect, Mass Spectrometer' },
      { code: 'D.4', name: 'D.4 – Electromagnetic Induction', desc: 'Faraday\'s Law, Lenz\'s Law, Magnetic Flux, AC Generation, Transformers' }
    ] },
    { code: 'E', kicker: 'Theme E', title: 'Nuclear & Quantum Physics', subs: [
      { code: 'E.1', name: 'E.1 – Atomic Structure', desc: 'Emission & Absorption Spectra, Rutherford Scattering, Bohr Hydrogen Model, Quantization of Angular Momentum' },
      { code: 'E.2', name: 'E.2 – Quantum Physics', desc: 'Photoelectric Effect, Wave-Particle Duality, de Broglie Wavelength, Compton Scattering' },
      { code: 'E.3', name: 'E.3 – Radioactive Decay', desc: 'Binding Energy, Mass-Energy Equivalence, Strong Nuclear Force, Quantitative Radioactive Decay, Half-Life, Neutrinos' },
      { code: 'E.4', name: 'E.4 – Nuclear Fission', desc: 'Nuclear Fission, Chain Reactions, Nuclear Power Generation' },
      { code: 'E.5', name: 'E.5 – Stellar Properties & Processes', desc: 'Nuclear Fusion in Stars, Stellar Evolution, Stellar Parallax, Stellar Spectra' }
    ] },
    { code: 'TOOLS', kicker: 'Scientific Skills & Tools', title: 'Scientific Skills & Tools', subs: [
      { code: 'TOOLS', name: 'Scientific Skills & Tools', desc: 'Measurement, Processing Uncertainties, Vectors, SI Units, Significant Figures, Accuracy, Precision' }
    ] }
  ];


  var CHEM_OUTLINE = [
    { code: 'S1', kicker: 'Structure 1', title: 'Models of the Particulate Nature of Matter', subs: [
      { code: 'S1.1', name: 'S1.1 – Introduction to the particulate nature of matter', desc: 'States of Matter, Changes of State, Kinetic Molecular Theory, Diffusion' },
      { code: 'S1.2', name: 'S1.2 – The nuclear atom', desc: 'Atomic Structure, Subatomic Particles, Isotopes, Mass Spectrometry' },
      { code: 'S1.3', name: 'S1.3 – Electron configurations', desc: 'Energy Levels, Orbitals, Electron Configurations, Emission Spectra' },
      { code: 'S1.4', name: 'S1.4 – Counting particles by mass: The mole', desc: 'Mole Concept, Avogadro Constant, Molar Mass, Empirical and Molecular Formula' },
      { code: 'S1.5', name: 'S1.5 – Ideal gases', desc: 'Ideal Gas Law, Gas Laws, Molar Volume, Kinetic Theory' }
    ] },
    { code: 'S2', kicker: 'Structure 2', title: 'Models of Bonding and Structure', subs: [
      { code: 'S2.1', name: 'S2.1 – The ionic model', desc: 'Ionic Bonding, Lattice Structure, Properties of Ionic Compounds' },
      { code: 'S2.2', name: 'S2.2 – The covalent model', desc: 'Covalent Bonding, Lewis Structures, Shapes of Molecules, Polarity' },
      { code: 'S2.3', name: 'S2.3 – The metallic model', desc: 'Metallic Bonding, Giant Metallic Structures, Properties of Metals, Alloys' },
      { code: 'S2.4', name: 'S2.4 – From models to materials', desc: 'Intermolecular Forces, Giant Molecular Structures, Physical Properties' }
    ] },
    { code: 'S3', kicker: 'Structure 3', title: 'Classification of Matter', subs: [
      { code: 'S3.1', name: 'S3.1 – The periodic table: Classification of elements', desc: 'Periodic Trends, Groups and Periods, Electron Configuration, Reactivity' },
      { code: 'S3.2', name: 'S3.2 – Functional groups: Classification of organic compounds', desc: 'Homologous Series, Functional Groups, IUPAC Naming, Structural Isomers' }
    ] },
    { code: 'R1', kicker: 'Reactivity 1', title: 'What Drives Chemical Reactions?', subs: [
      { code: 'R1.1', name: 'R1.1 – Measuring enthalpy changes', desc: 'Enthalpy Change, Calorimetry, q = mcΔT, Bond Enthalpies' },
      { code: 'R1.2', name: 'R1.2 – Energy cycles in reactions', desc: 'Hess Law, Enthalpy Cycles, Standard Enthalpy of Formation and Combustion' },
      { code: 'R1.3', name: 'R1.3 – Energy from fuels', desc: 'Fuels, Combustion, Energy Density, Greenhouse Gases' },
      { code: 'R1.4', name: 'R1.4 – Entropy and spontaneity', desc: 'Entropy, Spontaneity, Gibbs Free Energy' }
    ] },
    { code: 'R2', kicker: 'Reactivity 2', title: 'How Much, How Fast and How Far?', subs: [
      { code: 'R2.1', name: 'R2.1 – How much? The amount of chemical change', desc: 'Stoichiometry, Limiting Reactant, Titration Calculations, Yield' },
      { code: 'R2.2', name: 'R2.2 – How fast? The rate of chemical change', desc: 'Rate of Reaction, Collision Theory, Activation Energy, Catalysts, Boltzmann Distribution' },
      { code: 'R2.3', name: 'R2.3 – How far? The extent of chemical change', desc: 'Chemical Equilibrium, Le Chatelier Principle, Equilibrium Constants' }
    ] },
    { code: 'R3', kicker: 'Reactivity 3', title: 'What Are the Mechanisms of Chemical Change?', subs: [
      { code: 'R3.1', name: 'R3.1 – Proton transfer reactions', desc: 'Acids and Bases, pH, Neutralization, Buffers, Titration Curves' },
      { code: 'R3.2', name: 'R3.2 – Electron transfer reactions', desc: 'Redox Reactions, Oxidation States, Electrochemical Cells, Electrolysis' },
      { code: 'R3.3', name: 'R3.3 – Electron sharing reactions', desc: 'Radical Substitution, Addition Reactions, Reaction Mechanisms' },
      { code: 'R3.4', name: 'R3.4 – Electron-pair sharing reactions', desc: 'Nucleophilic Substitution, Condensation, Elimination Reactions' }
    ] },
    { code: 'TOOLS', kicker: 'Tools & Inquiries', title: 'Tools & Inquiries', subs: [
      { code: 'TOOLS.1', name: 'Experimental techniques', desc: 'Apparatus, Measurement, Laboratory Safety, Experimental Design' },
      { code: 'TOOLS.2', name: 'Mathematics tools', desc: 'Graphing, Units, Significant Figures, Error Analysis' },
      { code: 'TOOLS.3', name: 'Collecting and processing data', desc: 'Data Collection, Tables, Graphs, Processing Uncertainties' },
      { code: 'TOOLS.4', name: 'Concluding and evaluating', desc: 'Conclusions, Evaluation, Accuracy, Precision, Improvements' }
    ] }
  ];

  var MATH_AA_OUTLINE = [
    { code: 'AA1', kicker: 'Topic 1', title: 'Number & Algebra', subs: [
      { code: 'AA1.1', name: 'AA1.1 – Sequences & Series', desc: 'Arithmetic & Geometric Sequences, Sums, Sigma Notation, Applications' },
      { code: 'AA1.2', name: 'AA1.2 – Financial and Growth Models', desc: 'Compound Interest & Depreciation, Exponential Growth & Decay, Financial Modelling' },
      { code: 'AA1.3', name: 'AA1.3 – Exponents & Logarithms', desc: 'Exponent & Log Laws, Solving Exponential & Logarithmic Equations' },
      { code: 'AA1.4', name: 'AA1.4 – Binomial Theorem', desc: 'Pascal Triangle & nCr, Binomial Expansions, Finding Terms & Coefficients' },
      { code: 'AA1.5', name: 'AA1.5 – Counting Principles', desc: 'Permutations, Combinations, Arrangements, Counting Problems' },
      { code: 'AA1.6', name: 'AA1.6 – Complex Numbers', desc: 'Complex Arithmetic, Argand Diagrams, Modulus & Argument, Polar Form' },
      { code: 'AA1.7', name: 'AA1.7 – Complex Numbers: Geometric Representations', desc: 'Geometric Representation, Loci, Roots of Complex Numbers' },
      { code: 'AA1.8', name: 'AA1.8 – Proofs', desc: 'Simple Deductive Proofs, LHS to RHS Proofs, Proof by Contradiction' },
      { code: 'AA1.9', name: 'AA1.9 – Proof by Induction: Series, Divisibility, Inequalities', desc: 'Mathematical Induction, Series, Divisibility, Inequalities' },
      { code: 'AA1.10', name: 'AA1.10 – Proof by Induction: Differentiation, Integration', desc: 'Mathematical Induction Applied to Calculus' },
      { code: 'AA1.11', name: 'AA1.11 – Systems of Equations', desc: 'Simultaneous Equations, Linear Systems, Intersection of Curves' }
    ] },
    { code: 'AA2', kicker: 'Topic 2', title: 'Functions', subs: [
      { code: 'AA2.1', name: 'AA2.1 – Properties of Functions', desc: 'Domain & Range, Composite & Inverse Functions, Function Notation' },
      { code: 'AA2.2', name: 'AA2.2 – Quadratics', desc: 'Quadratic Equations, Discriminant, Completing the Square, Inequalities' },
      { code: 'AA2.3', name: 'AA2.3 – Rational Functions', desc: 'Rational Expressions, Asymptotes, Graphing Rational Functions' },
      { code: 'AA2.4', name: 'AA2.4 – Exponential & Logarithmic Functions', desc: 'Exponential & Logarithmic Graphs, Transformations, Equations' },
      { code: 'AA2.5', name: 'AA2.5 – Polynomials', desc: 'Polynomial Operations, Roots, Factor & Remainder Theorem' },
      { code: 'AA2.6', name: 'AA2.6 – Modulus & Inequalities', desc: 'Modulus Functions, Absolute Value Equations, Inequalities' },
      { code: 'AA2.7', name: 'AA2.7 – Transformations', desc: 'Translations, Reflections, Stretches, Composite Transformations' },
      { code: 'AA2.8', name: 'AA2.8 – Function Sketching', desc: 'Sketching Graphs, Key Features, Curve Analysis' }
    ] },
    { code: 'AA3', kicker: 'Topic 3', title: 'Geometry & Trigonometry', subs: [
      { code: 'AA3.1', name: 'AA3.1 – Triangle Geometry', desc: 'Sine & Cosine Rules, Area of a Triangle, 3D Trigonometry' },
      { code: 'AA3.2', name: 'AA3.2 – Circle Geometry', desc: 'Arcs, Sectors, Segments, Angles in Circles' },
      { code: 'AA3.3', name: 'AA3.3 – Geometry & Shapes', desc: 'Volume & Surface Area, Angles, Similar Shapes' },
      { code: 'AA3.4', name: 'AA3.4 – Trigonometric Identities & Graphs', desc: 'Identities, Solving Trigonometric Equations, Graphs' },
      { code: 'AA3.5', name: 'AA3.5 – Trigonometric Functions', desc: 'Sine, Cosine & Tangent, Unit Circle, Reciprocal Functions' },
      { code: 'AA3.6', name: 'AA3.6 – Vectors', desc: 'Vector Operations, Scalar Product, Lines in 3D' },
      { code: 'AA3.7', name: 'AA3.7 – Vectors & Planes', desc: 'Planes, Vector Equations, Angles, Intersections' }
    ] },
    { code: 'AA4', kicker: 'Topic 4', title: 'Statistics & Probability', subs: [
      { code: 'AA4.1', name: 'AA4.1 – Statistics', desc: 'Mean, Median, Mode, Standard Deviation, Variance, Box Plots' },
      { code: 'AA4.2', name: 'AA4.2 – Bivariate Statistics', desc: 'Scatter Diagrams, Correlation, Least Squares Regression' },
      { code: 'AA4.3', name: 'AA4.3 – Probability', desc: 'Venn Diagrams, Tree Diagrams, Conditional Probability' },
      { code: 'AA4.4', name: 'AA4.4 – Distributions', desc: 'Discrete & Continuous Distributions, Expectation, Variance' },
      { code: 'AA4.5', name: 'AA4.5 – Continuous Random Variables', desc: 'Probability Density Functions, Cumulative Distribution, Expectation' },
      { code: 'AA4.6', name: 'AA4.6 – Binomial Distribution', desc: 'Binomial Distribution, Mean & Variance, Probabilities' },
      { code: 'AA4.7', name: 'AA4.7 – Normal Distribution', desc: 'Normal Distribution, Standard Normal, z-values, Inverse Normal' }
    ] },
    { code: 'AA5', kicker: 'Topic 5', title: 'Calculus I', subs: [
      { code: 'AA5.1', name: 'AA5.1 – Differential Calculus', desc: 'Derivatives, Rules of Differentiation, Tangents & Normals' },
      { code: 'AA5.2', name: 'AA5.2 – Trigonometric Differentiation', desc: 'Derivatives of Trigonometric Functions, Chain Rule' },
      { code: 'AA5.3', name: 'AA5.3 – Optimization', desc: 'Maximum & Minimum Problems, Stationary Points' },
      { code: 'AA5.4', name: 'AA5.4 – L Hopital Rule', desc: 'Limits, Indeterminate Forms, L Hopital Rule' },
      { code: 'AA5.5', name: 'AA5.5 – Implicit Differentiation', desc: 'Implicit Functions, Differentiating with Respect to x' },
      { code: 'AA5.6', name: 'AA5.6 – Related Rates of Change', desc: 'Rates of Change, Connected Variables, Applications' },
      { code: 'AA5.7', name: 'AA5.7 – Kinematics', desc: 'Displacement, Velocity, Acceleration, Motion Graphs' }
    ] },
    { code: 'AA6', kicker: 'Topic 6', title: 'Calculus II', subs: [
      { code: 'AA6.1', name: 'AA6.1 – Integral Calculus', desc: 'Indefinite & Definite Integrals, Areas Under Curves' },
      { code: 'AA6.2', name: 'AA6.2 – Volumes of Revolution', desc: 'Volumes of Revolution, Rotating Curves, Integration' },
      { code: 'AA6.3', name: 'AA6.3 – Integration: Parts & Substitution', desc: 'Integration by Parts, Integration by Substitution' },
      { code: 'AA6.4', name: 'AA6.4 – Trigonometric Integration', desc: 'Integrals of Trigonometric Functions' },
      { code: 'AA6.5', name: 'AA6.5 – Kinematics Integration & Mixed', desc: 'Displacement, Velocity, Acceleration, Mixed Problems' },
      { code: 'AA6.6', name: 'AA6.6 – Differential Equations', desc: 'First Order Differential Equations, Separable Variables, Slope Fields' },
      { code: 'AA6.7', name: 'AA6.7 – Maclaurin Series', desc: 'Maclaurin Series, Series Expansions, Approximations' }
    ] }
  ];

  var MATH_AI_OUTLINE = [
    { code: 'AI1', kicker: 'Topic 1', title: 'Number & Algebra', subs: [
      { code: 'AI1.1', name: 'AI1.1 – Number Skills', desc: 'Standard Form, Rounding, Percentages, Approximation' },
      { code: 'AI1.2', name: 'AI1.2 – Sequences and Series', desc: 'Arithmetic & Geometric Sequences, Sums, Applications' },
      { code: 'AI1.3', name: 'AI1.3 – Financial Mathematics', desc: 'Compound Interest, Loans, Bonds, Depreciation' },
      { code: 'AI1.4', name: 'AI1.4 – Complex Numbers', desc: 'Complex Arithmetic, Argand Diagrams, Polar Form' },
      { code: 'AI1.5', name: 'AI1.5 – Matrices', desc: 'Matrix Operations, Determinants, Inverses, Eigenvalues' },
      { code: 'AI1.6', name: 'AI1.6 – Systems of Linear Equations', desc: 'Linear Systems, Intersection of Lines, Matrix Methods' }
    ] },
    { code: 'AI2', kicker: 'Topic 2', title: 'Functions I', subs: [
      { code: 'AI2.1', name: 'AI2.1 – Straight Line Equations', desc: 'Gradient, Intercepts, Equations of Lines' },
      { code: 'AI2.2', name: 'AI2.2 – Linear Functions', desc: 'Linear Models, Applications, Piecewise Linear' },
      { code: 'AI2.3', name: 'AI2.3 – Quadratic Functions', desc: 'Quadratic Models, Roots, Vertex, Applications' },
      { code: 'AI2.4', name: 'AI2.4 – Cubic Functions', desc: 'Cubic Graphs, Key Features, Transformations' },
      { code: 'AI2.5', name: 'AI2.5 – Direct and Inverse Variation', desc: 'Direct Variation, Inverse Variation, Proportion' },
      { code: 'AI2.6', name: 'AI2.6 – Exponential Functions', desc: 'Exponential Growth & Decay, Modelling' },
      { code: 'AI2.7', name: 'AI2.7 – Logarithmic Functions', desc: 'Logarithms, Log Laws, Solving Equations' }
    ] },
    { code: 'AI3', kicker: 'Topic 3', title: 'Functions II', subs: [
      { code: 'AI3.1', name: 'AI3.1 – Sinusoidal Functions', desc: 'Sine & Cosine Models, Amplitude, Period, Phase Shift' },
      { code: 'AI3.2', name: 'AI3.2 – Logistic Functions', desc: 'Logistic Growth, Carrying Capacity, Modelling' },
      { code: 'AI3.3', name: 'AI3.3 – Piecewise Functions', desc: 'Piecewise Models, Step Functions, Applications' },
      { code: 'AI3.4', name: 'AI3.4 – Other Functions', desc: 'Power and Other Models' },
      { code: 'AI3.5', name: 'AI3.5 – Composite Functions', desc: 'Composite Functions, Domain & Range, Notation' },
      { code: 'AI3.6', name: 'AI3.6 – Inverse Functions', desc: 'Inverse Functions, Domain & Range, Graphs' },
      { code: 'AI3.7', name: 'AI3.7 – Function Transformations', desc: 'Translations, Reflections, Stretches, Composite Transformations' }
    ] },
    { code: 'AI4', kicker: 'Topic 4', title: 'Geometry & Trigonometry', subs: [
      { code: 'AI4.1', name: 'AI4.1 – Geometry of 3D Shapes', desc: 'Volume & Surface Area, 3D Geometry, Right Triangles' },
      { code: 'AI4.2', name: 'AI4.2 – Triangle Geometry', desc: 'Sine Rule, Cosine Rule, Areas, Bearings' },
      { code: 'AI4.3', name: 'AI4.3 – Circle Geometry', desc: 'Arcs, Sectors, Segments, Circle Theorems' },
      { code: 'AI4.4', name: 'AI4.4 – Mixed Geometry', desc: 'Combined Geometry Problems, Compass Directions' },
      { code: 'AI4.5', name: 'AI4.5 – Voronoi Diagrams', desc: 'Voronoi Diagrams, Perpendicular Bisectors, Nearest Neighbour' },
      { code: 'AI4.6', name: 'AI4.6 – Geometric Transformations', desc: 'Translations, Rotations, Reflections, Enlargements' },
      { code: 'AI4.7', name: 'AI4.7 – Vectors', desc: 'Vector Operations, Magnitude, Direction, Applications' },
      { code: 'AI4.8', name: 'AI4.8 – Graph Theory', desc: 'Vertices, Edges, Degree, Trails, Circuits, Spanning Trees' }
    ] },
    { code: 'AI5', kicker: 'Topic 5', title: 'Statistics & Probability I', subs: [
      { code: 'AI5.1', name: 'AI5.1 – Descriptive Statistics', desc: 'Mean, Median, Mode, Quartiles, Standard Deviation, Box Plots' },
      { code: 'AI5.2', name: 'AI5.2 – Probability', desc: 'Probability Rules, Venn Diagrams, Tree Diagrams' },
      { code: 'AI5.3', name: 'AI5.3 – Transition Matrices and Markov Chains', desc: 'Transition Matrices, State Vectors, Markov Chains' },
      { code: 'AI5.4', name: 'AI5.4 – Discrete Probability Distributions', desc: 'Discrete Random Variables, Expected Value, Variance' },
      { code: 'AI5.5', name: 'AI5.5 – The Binomial Distribution', desc: 'Binomial Distribution, Mean & Variance, Probabilities' },
      { code: 'AI5.6', name: 'AI5.6 – The Poisson Distribution', desc: 'Poisson Distribution, Mean & Variance, Applications' },
      { code: 'AI5.7', name: 'AI5.7 – The Normal Distribution', desc: 'Normal Distribution, z-values, Inverse Normal' }
    ] },
    { code: 'AI6', kicker: 'Topic 6', title: 'Statistics & Probability II', subs: [
      { code: 'AI6.1', name: 'AI6.1 – Linear Regression', desc: 'Scatter Diagrams, Correlation, Regression Line' },
      { code: 'AI6.2', name: 'AI6.2 – Spearman Rank Correlation', desc: 'Rank Correlation, Spearman Coefficient, Interpretation' },
      { code: 'AI6.3', name: 'AI6.3 – Non-linear Regression', desc: 'Non-linear Models, Transformations, Regression' },
      { code: 'AI6.4', name: 'AI6.4 – Chi-squared Tests', desc: 'Chi-squared Test, Contingency Tables, Goodness of Fit' },
      { code: 'AI6.5', name: 'AI6.5 – t-tests and z-tests', desc: 'Hypothesis Testing, t-tests, z-tests' },
      { code: 'AI6.6', name: 'AI6.6 – Confidence Intervals', desc: 'Confidence Intervals, Margin of Error, Interpretation' },
      { code: 'AI6.7', name: 'AI6.7 – Linear Regression Tests', desc: 'Linear Regression t-test, Inference for Slope' },
      { code: 'AI6.8', name: 'AI6.8 – Tests for Population Mean and Proportion', desc: 'Hypothesis Tests, Population Mean, Proportion' }
    ] },
    { code: 'AI7', kicker: 'Topic 7', title: 'Calculus', subs: [
      { code: 'AI7.1', name: 'AI7.1 – Differentiation', desc: 'Derivatives, Rules, Tangents, Rates of Change' },
      { code: 'AI7.2', name: 'AI7.2 – Optimization', desc: 'Maximum & Minimum Problems, Stationary Points' },
      { code: 'AI7.3', name: 'AI7.3 – Anti-differentiation', desc: 'Indefinite Integrals, Integration Rules' },
      { code: 'AI7.4', name: 'AI7.4 – Integration and Areas', desc: 'Definite Integrals, Areas Under Curves, Applications' },
      { code: 'AI7.5', name: 'AI7.5 – The Trapezoidal Rule', desc: 'Trapezoidal Rule, Numerical Integration' },
      { code: 'AI7.6', name: 'AI7.6 – Integration and Volumes', desc: 'Volumes of Revolution, Integration' },
      { code: 'AI7.7', name: 'AI7.7 – Kinematics', desc: 'Displacement, Velocity, Acceleration, Motion Graphs' },
      { code: 'AI7.8', name: 'AI7.8 – Differential Equations', desc: 'Differential Equations, Separable Variables, Slope Fields' }
    ] }
  ];

  var BUSINESS_OUTLINE = [
    { code: 'BM1', kicker: 'Unit 1', title: 'Introduction to Business Management', subs: [
      { code: 'BM1.1', name: 'BM1.1 – What is a Business?', desc: 'Business Activity, Inputs, Outputs, Sectors, Adding Value' },
      { code: 'BM1.2', name: 'BM1.2 – Types of Business Entities', desc: 'Sole Trader, Partnership, Private Limited, Public Limited, For-Profit and Non-Profit' },
      { code: 'BM1.3', name: 'BM1.3 – Business Objectives', desc: 'Mission, Vision, Aims, Objectives, SMART Goals' },
      { code: 'BM1.4', name: 'BM1.4 – Stakeholders', desc: 'Internal and External Stakeholders, Stakeholder Conflict, Objectives' },
      { code: 'BM1.5', name: 'BM1.5 – Growth and Evolution', desc: 'Organic Growth, External Growth, Mergers, Takeovers, Joint Ventures' },
      { code: 'BM1.6', name: 'BM1.6 – Multinational Companies', desc: 'MNCs, Globalisation, Reasons for Expansion, Advantages and Disadvantages' }
    ] },
    { code: 'BM2', kicker: 'Unit 2', title: 'Human Resource Management', subs: [
      { code: 'BM2.1', name: 'BM2.1 – Introduction to Human Resource Management', desc: 'Human Resource Planning, Workforce Planning, Recruitment and Selection' },
      { code: 'BM2.2', name: 'BM2.2 – Organizational Structure', desc: 'Hierarchy, Span of Control, Delegation, Centralisation, Decentralisation, Delayering' },
      { code: 'BM2.3', name: 'BM2.3 – Leadership and Management', desc: 'Leadership Styles, Autocratic, Democratic, Laissez-faire, Paternalistic' },
      { code: 'BM2.4', name: 'BM2.4 – Motivation and Demotivation', desc: 'Motivation Theories, Maslow, Herzberg, Financial and Non-financial Rewards' },
      { code: 'BM2.5', name: 'BM2.5 – Organizational Culture', desc: 'Organizational Culture, Cultural Change, Types of Culture' },
      { code: 'BM2.6', name: 'BM2.6 – Communication', desc: 'Channels of Communication, Barriers, Formal and Informal Communication' },
      { code: 'BM2.7', name: 'BM2.7 – Industrial Employee Relations', desc: 'Trade Unions, Collective Bargaining, Industrial Action, Conflict Resolution' }
    ] },
    { code: 'BM3', kicker: 'Unit 3', title: 'Finance and Accounts', subs: [
      { code: 'BM3.1', name: 'BM3.1 – Introduction to Finance', desc: 'Role of Finance, Finance Departments, Financial Management' },
      { code: 'BM3.2', name: 'BM3.2 – Sources of Finance', desc: 'Internal and External Sources, Short-term and Long-term Finance' },
      { code: 'BM3.3', name: 'BM3.3 – Costs and Revenues', desc: 'Fixed, Variable, Total Costs, Revenue, Contribution, Break-even' },
      { code: 'BM3.4', name: 'BM3.4 – Final Accounts', desc: 'Income Statement, Balance Sheet, Depreciation, Provisions' },
      { code: 'BM3.5', name: 'BM3.5 – Profitability and Liquidity Ratio Analysis', desc: 'Gross Profit Margin, Net Profit Margin, Liquidity Ratios, ROCE' },
      { code: 'BM3.6', name: 'BM3.6 – Efficiency Ratio Analysis', desc: 'Stock Turnover, Debtor Days, Creditor Days, Asset Turnover' },
      { code: 'BM3.7', name: 'BM3.7 – Cash Flow', desc: 'Cash Flow Forecasts, Cash Flow Statements, Liquidity Problems' },
      { code: 'BM3.8', name: 'BM3.8 – Investment Appraisal', desc: 'Payback Period, Average Rate of Return, Net Present Value' },
      { code: 'BM3.9', name: 'BM3.9 – Budgets', desc: 'Budgeting, Variance Analysis, Budgetary Control' }
    ] },
    { code: 'BM4', kicker: 'Unit 4', title: 'Marketing', subs: [
      { code: 'BM4.1', name: 'BM4.1 – Introduction to Marketing', desc: 'Marketing, Marketing Objectives, Market Segmentation, Niche and Mass Markets' },
      { code: 'BM4.2', name: 'BM4.2 – Marketing Planning', desc: 'Marketing Plan, Marketing Strategy, Market Analysis' },
      { code: 'BM4.3', name: 'BM4.3 – Sales Forecasting', desc: 'Sales Forecasting, Time Series, Extrapolation, Confidence Intervals' },
      { code: 'BM4.4', name: 'BM4.4 – Market Research', desc: 'Primary and Secondary Research, Qualitative and Quantitative Data, Sampling' },
      { code: 'BM4.5', name: 'BM4.5 – The Seven Ps of the Marketing Mix', desc: 'Product, Price, Place, Promotion, People, Process, Physical Evidence' },
      { code: 'BM4.6', name: 'BM4.6 – International Marketing', desc: 'Global Marketing, International Markets, Glocalisation' }
    ] },
    { code: 'BM5', kicker: 'Unit 5', title: 'Operations Management', subs: [
      { code: 'BM5.1', name: 'BM5.1 – Introduction to Operations Management', desc: 'Operations, Operations Objectives, Quality, Value Adding' },
      { code: 'BM5.2', name: 'BM5.2 – Operations Methods', desc: 'Job Production, Batch Production, Mass Production, Mass Customisation, Kaizen' },
      { code: 'BM5.3', name: 'BM5.3 – Lean Production and Quality Management', desc: 'Lean Production, JIT, Kaizen, Quality Control, Quality Assurance, TQM' },
      { code: 'BM5.4', name: 'BM5.4 – Location', desc: 'Factors Influencing Location, Location Decisions, Offshoring, Nearshoring' },
      { code: 'BM5.5', name: 'BM5.5 – Break-Even Analysis', desc: 'Break-through Analysis, Contribution, Margin of Safety' },
      { code: 'BM5.6', name: 'BM5.6 – Production Planning', desc: 'Production Planning, Capacity Utilisation, Productivity, Inventory Control' },
      { code: 'BM5.7', name: 'BM5.7 – Crisis Management and Contingency Planning', desc: 'Crisis Management, Contingency Planning, Risk Management' },
      { code: 'BM5.8', name: 'BM5.8 – Research and Development', desc: 'R&D, Innovation, Patents, Product Development' },
      { code: 'BM5.9', name: 'BM5.9 – Management Information Systems', desc: 'Management Information Systems, Data, Information, IT Systems' }
    ] },
    { code: 'BM6', kicker: 'Unit 6', title: 'Business Management Toolkit', subs: [
      { code: 'BM6.1', name: 'BM6.1 – SWOT Analysis', desc: 'Strengths, Weaknesses, Opportunities, Threats' },
      { code: 'BM6.2', name: 'BM6.2 – Ansoff Matrix', desc: 'Market Penetration, Product Development, Market Development, Diversification' },
      { code: 'BM6.3', name: 'BM6.3 – STEEPLE Analysis', desc: 'Social, Technological, Economic, Environmental, Political, Legal, Ethical' },
      { code: 'BM6.4', name: 'BM6.4 – Boston Consultancy Group Matrix', desc: 'Stars, Cash Cows, Question Marks, Dogs' },
      { code: 'BM6.5', name: 'BM6.5 – Business Plan', desc: 'Business Plan, Components, Purposes, Evaluation' },
      { code: 'BM6.6', name: 'BM6.6 – Decision Trees', desc: 'Decision Trees, Expected Values, Probabilities, Risk' },
      { code: 'BM6.7', name: 'BM6.7 – Descriptive Statistics', desc: 'Mean, Median, Mode, Standard Deviation, Quartiles, Spread' },
      { code: 'BM6.8', name: 'BM6.8 – Circular Business Models', desc: 'Circular Economy, Recycling, Reuse, Sustainable Business Models' },
      { code: 'BM6.9', name: 'BM6.9 – Gantt Charts', desc: 'Gantt Charts, Scheduling, Project Management' },
      { code: 'BM6.10', name: 'BM6.10 – Porters Generic Strategies', desc: 'Cost Leadership, Differentiation, Focus Strategy' },
      { code: 'BM6.11', name: 'BM6.11 – Hofstedes Cultural Dimensions', desc: 'Power Distance, Individualism, Masculinity, Uncertainty Avoidance, Long-term Orientation' },
      { code: 'BM6.12', name: 'BM6.12 – Force Field Analysis', desc: 'Driving Forces, Restraining Forces, Change Management' },
      { code: 'BM6.13', name: 'BM6.13 – Critical Path Analysis', desc: 'Network Diagrams, Critical Path, Float, Earliest and Latest Times' },
      { code: 'BM6.14', name: 'BM6.14 – Contribution', desc: 'Contribution per Unit, Total Contribution, Break-even Analysis' },
      { code: 'BM6.15', name: 'BM6.15 – Simple Linear Regression', desc: 'Regression Line, Correlation, Extrapolation' }
    ] }
  ];

  var SUBJ_OUTLINES = { '物理': PHYS_OUTLINE, '商业管理': BUSINESS_OUTLINE, '化学': CHEM_OUTLINE, '数学 AA': MATH_AA_OUTLINE, '数学 AI': MATH_AI_OUTLINE };
  var SUBJ_CRUMBS = { '物理': 'IB Physics · 物理', '商业管理': 'IB Business Management · 商业管理', '化学': 'IB Chemistry · 化学', '数学 AA': 'IB Mathematics AA · 数学 AA', '数学 AI': 'IB Mathematics AI · 数学 AI' };
  function curOutline() { return SUBJ_OUTLINES[(state.browse && state.browse.subject) || '物理'] || PHYS_OUTLINE; }
  function curSubject() { return (state.browse && state.browse.subject) || '物理'; }
  function subjectCrumb() { return SUBJ_CRUMBS[curSubject()] || 'IB'; }

  var HL_ONLY_CODES = {"物理":["A.5","B.4"],"化学":["R1.4"],"数学 AA":["AA1.5","AA1.6","AA1.7","AA1.9","AA1.10","AA1.11","AA2.5","AA2.6","AA3.6","AA3.7","AA4.5","AA5.4","AA5.5","AA5.6","AA6.2","AA6.6","AA6.7"],"数学 AI":["AI1.4","AI1.5","AI3.2","AI3.3","AI3.5","AI3.6","AI3.7","AI4.6","AI4.7","AI4.8","AI5.3","AI5.6","AI6.4","AI6.5","AI6.6","AI6.7","AI6.8","AI7.6","AI7.8"],"商业管理":["BM2.5","BM2.7","BM3.6","BM3.9","BM4.3","BM4.6","BM5.3","BM5.6","BM5.7","BM5.8","BM5.9","BM6.9","BM6.10","BM6.11","BM6.12","BM6.13","BM6.14","BM6.15"]};
  (function markHlOnly() {
    Object.keys(HL_ONLY_CODES).forEach(function (subj) {
      var O = SUBJ_OUTLINES[subj] || [];
      O.forEach(function (th) { th.subs.forEach(function (s) { if (HL_ONLY_CODES[subj].indexOf(s.code) >= 0) s.hlOnly = true; }); });
    });
  })();

  function autoDetectQuestionType(it) {
    if (it.questionType) return;
    var q = it.question || '';
    var lines = q.split('\n');
    var marks = [];
    for (var i = 0; i < lines.length; i++) {
      var ln = lines[i];
      var m = ln.match(/^\s*\(?([A-D])\)?\s*[.．、)）]\s*(.*)$/);
      if (!m) m = ln.match(/^\s*([A-D])\s{2,}(.*)$/);
      if (!m) m = ln.match(/^\s*([A-D])\s+(.*)$/);
      if (m) marks.push({ key: m[1], line: i, rest: m[2] });
    }
    var seq = null;
    for (var k = 0; k + 3 < marks.length; k++) {
      if (marks[k].key === 'A' && marks[k+1].key === 'B' && marks[k+2].key === 'C' && marks[k+3].key === 'D') seq = marks.slice(k, k + 4);
    }
    if (seq) {
      it.questionType = '选择题';
      it.mcqStem = lines.slice(0, seq[0].line).join('\n').trim();
      it.options = seq.map(function (mk, k2) {
        var end = k2 < 3 ? seq[k2+1].line : lines.length;
        var text = mk.rest || '';
        if (end > mk.line + 1) text += '\n' + lines.slice(mk.line + 1, end).join('\n');
        return { key: mk.key, text: text.trim() };
      });
    } else {
      it.questionType = '大题';
    }
  }
  function autoClassifyItem(itemId) {
    if (!state.cloud || typeof Cloud === 'undefined' || !Cloud.tag) return Promise.resolve(false);
    return Cloud.tag(itemId).then(function () { return bootData(); }).then(function () {
      renderCurrent();
      autoOutlineTag(itemId);
      return true;
    }).catch(function () { return false; });
  }

  // 排队分类：一次一个，失败（多为 429 限流）隔一会儿重试
  function autoClassifyQueue(ids) {
    var i = 0, tries = {};
    function step() {
      if (i >= ids.length) { toast('全部题目已分类完成', 'ok'); return; }
      var id = ids[i];
      autoClassifyItem(id).then(function (ok) {
        if (ok) { i++; setTimeout(step, 1500); }
        else {
          tries[id] = (tries[id] || 0) + 1;
          if (tries[id] <= 4) { toast('AI 限流，稍后重试（' + tries[id] + '/4）…', 'ok'); setTimeout(step, 7000 * tries[id]); }
          else { i++; setTimeout(step, 1500); }
        }
      });
    }
    step();
  }

  function guessSubject(text) {
    var hay = String(text || '');
    function scoreOf(re) { var m = hay.match(re); return m ? m.length : 0; }
    var chemScore = scoreOf(/chemical|reaction|acid|alkali|enthalpy|mole|titrat|equilibrium|oxid|redox|electrolys|calorimet|concentration|NaOH|HCl|H2SO4|KMnO4|H2O2|CO2|H2O|NH3|CuSO4|Br2|KCl|NaCl|mol dm|mol\s*dm/gi);
    var physScore = scoreOf(/velocity|acceleration|force|momentum|friction|circuit|voltage|current|resistance|wavelength|photon|capacitor|magnetic|electric field|pressure|density|moment of inertia|angular|kinetic energy|potential energy|newton|joule|ohm/gi);
    var mathScore = scoreOf(/integral|derivative|differentiat|matrix|vector|probabilit|trigonometric|logarithm|polynomial|function f|gradient|geometric|series/gi);
    var formulaScore = (hay.match(/[A-Z][a-z]?\d+(?:\([a-z]+\))?/g) || []).length;
    if (chemScore + formulaScore * 0.5 > Math.max(physScore, mathScore) && chemScore + formulaScore * 0.5 >= 2) return '化学';
    if (physScore > Math.max(chemScore + formulaScore * 0.5, mathScore) && physScore >= 2) return '物理';
    return '';
  }
  function autoOutlineTag(itemId) {
    if (!state.cloud || typeof Cloud === 'undefined' || !Cloud.outlineTag) return;
    var it = byId(state.items || [], 'id', itemId); if (!it) return;
    var O = SUBJ_OUTLINES[it.subject || '']; if (!O) return;
    if (!(it.question || '').trim()) return;
    var go = function () {
      var opts = [];
      O.forEach(function (th) { th.subs.forEach(function (s2) { opts.push({ code: s2.code, name: s2.name, desc: s2.desc || '' }); }); });
      Cloud.outlineTag(itemId, it.subject, opts).then(function (res) {
        if (res && res.ok && res.code) {
          it.physTopic = res.code;
          toast('已自动归类到大纲：' + res.code, 'ok');
          if (state.tab === 'browse') renderBrowse();
        }
      }).catch(function () {});
    };
    if (!it.questionType) {
      autoDetectQuestionType(it);
      DataStore.put('items', it).then(go).catch(go);
    } else {
      go();
    }
  }
  function physDifficulty(it) { var d = Number(it.difficulty || 0); if (d <= 2) return '易'; if (d === 3) return '中'; return '难'; }
  function physDots(n) { var s = '', d = Math.max(0, Math.min(5, Number(n) || 0)); for (var i = 1; i <= 5; i++) s += '<span class="bw-dot' + (i <= d ? ' on' : '') + '">●</span>'; return s; }
  function physFilterItems(theme, sub) {
    return (state.items || []).filter(function (it) {
      if (it.subject !== curSubject()) return false;
      var t = it.physTopic || '';
      if (!theme) return true;
      if (theme === 'TOOLS') return t === 'TOOLS';
      if (sub) return t === sub;
      return t.indexOf(theme + '.') === 0;
    });
  }
  function physThemeOf(code) { var O = curOutline(); for (var i = 0; i < O.length; i++) if (O[i].code === code) return O[i]; return null; }
  function physSubOf(theme, code) { var th = physThemeOf(theme); if (!th) return null; for (var i = 0; i < th.subs.length; i++) if (th.subs[i].code === code) return th.subs[i]; return null; }

  function physOutlineHTML() {
    var h = '';
    curOutline().forEach(function (th) {
      h += '<section class="bw-theme"><div class="bw-kicker">' + esc(th.kicker) + '</div><h2 class="bw-title">' + esc(th.title) + '</h2><div class="bw-grid">';
      h += '<div class="bw-card"><h3 class="bw-card-t">' + (th.code === 'TOOLS' ? 'All' : th.kicker + ' All') + '</h3><p class="bw-card-d">All questions in ' + esc(th.title) + '</p><div class="bw-foot"><button class="bw-open" data-action="phys-open" data-theme="' + th.code + '" data-sub="">Open Study</button></div></div>';
      th.subs.forEach(function (s) {
        h += '<div class="bw-card' + (s.hlOnly ? ' hl' : '') + '"><h3 class="bw-card-t">' + esc(s.name) + (s.hlOnly ? ' <span class="bw-hl">HL ONLY</span>' : '') + '</h3><p class="bw-card-d">' + esc(s.desc) + '</p><div class="bw-foot"><button class="bw-open" data-action="phys-open" data-theme="' + th.code + '" data-sub="' + esc(s.code) + '">Open Study</button></div></div>';
      });
      h += '</div></section>';
    });
    return h;
  }

  function physListHTML(b) {
    var th = physThemeOf(b.theme) || { code: '', title: '' };
    var sub = b.sub ? physSubOf(b.theme, b.sub) : null;
    var all = physFilterItems(b.theme, b.sub);
    var list = all.filter(function (it) {
      if (b.fType && (it.questionType || '大题') !== b.fType) return false;
      if (b.fLevel && physDifficulty(it) !== b.fLevel) return false;
      var mastered = it.status === 'mastered';
      if (b.fDone === 'done' && !mastered) return false;
      if (b.fDone === 'todo' && mastered) return false;
      return true;
    });
    var h = '';
    h += '<div class="bw-listhead"><div class="bw-kicker">' + esc(th.kicker || '') + '</div><h1 class="bw-title">' + esc(sub ? sub.name : (th.title || 'All')) + '</h1><p class="bw-desc">' + esc(sub ? sub.desc : ('All questions in ' + th.title)) + '</p></div>';
    h += '<div class="bw-filters">';
    h += '<div class="bw-filter"><span class="bw-flabel">题型</span>';
    [['', '全部'], ['选择题', '选择题'], ['大题', '大题']].forEach(function (o) { h += '<button class="bw-chip' + ((b.fType || '') === o[0] ? ' on' : '') + '" data-action="phys-filter" data-kind="fType" data-val="' + o[0] + '">' + o[1] + '</button>'; });
    h += '</div><div class="bw-filter"><span class="bw-flabel">难度</span>';
    [['', '全部'], ['易', '易'], ['中', '中'], ['难', '难']].forEach(function (o) { h += '<button class="bw-chip' + ((b.fLevel || '') === o[0] ? ' on' : '') + '" data-action="phys-filter" data-kind="fLevel" data-val="' + o[0] + '">' + o[1] + '</button>'; });
    h += '</div><div class="bw-filter"><span class="bw-flabel">状态</span>';
    [['', '全部'], ['todo', '未完成'], ['done', '已完成']].forEach(function (o) { h += '<button class="bw-chip' + ((b.fDone || '') === o[0] ? ' on' : '') + '" data-action="phys-filter" data-kind="fDone" data-val="' + o[0] + '">' + o[1] + '</button>'; });
    h += '</div><span class="bw-count">共 ' + list.length + ' 题</span></div>';
    if (!list.length) h += '<p class="muted bw-empty">这个筛选条件下还没有题。</p>';
    h += list.map(function (it, i) {
      var tab = (state.physOpen || {})[it.id] || '';
      return physQuestionBlock(it, i + 1, tab);
    }).join('');
    return h;
  }

  function physMSHTML(it) {
    var h = '';
    if (it.answer) h += '<p class="bw-msans"><b>Answer: ' + esc(it.answer) + '</b></p>';
    if (it.correctAnswer) h += '<div class="bw-ms">' + renderMathText(it.correctAnswer) + '</div>';
    var ms = it.markScheme;
    if (Array.isArray(ms) && ms.length) h += '<div class="bw-ms">' + ms.map(function (x) { return renderMathText(String(x)); }).join('<br>') + '</div>';
    else if (typeof ms === 'string' && ms.trim()) h += '<div class="bw-ms">' + renderMathText(ms) + '</div>';
    if (!h) h = '<p class="muted">暂无标准答案 / Mark Scheme</p>';
    return h;
  }

  function physAnswerHTML(it, parts) {
    var h = '<div class="bw-answers">';
    if (!parts.length) {
      h += '<div class="bw-part"><div class="bw-blank big" contenteditable="true" data-part="main" data-item="' + esc(it.id) + '" data-ph="在这里写答案…"></div><div class="bw-btools"><button type="button" class="bw-btool" data-action="phys-formula" data-id="' + esc(it.id) + '" data-part="main">∑ 公式</button></div></div>';
    } else {
      parts.forEach(function (p) {
        var key = it.id + '|' + p.label;
        var draft = (state.physDrafts || {})[key] || '';
        h += '<div class="bw-part"><div class="bw-part-text"><b>(' + esc(p.label) + ')</b> ' + renderMathText(p.body) + '</div>' +
          '<div class="bw-blank" contenteditable="true" data-part="' + esc(p.label) + '" data-item="' + esc(it.id) + '" data-ph="第 (' + esc(p.label) + ') 小题 · 在这里写答案">' + draft + '</div>' +
          '<div class="bw-btools"><button type="button" class="bw-btool" data-action="phys-formula" data-id="' + esc(it.id) + '" data-part="' + esc(p.label) + '">∑ 公式</button></div></div>';
      });
    }
    h += '<div class="bw-submitrow"><button class="btn primary" data-action="phys-submit" data-id="' + esc(it.id) + '">提交 · AI 批改</button><span class="muted">每小问一个空 · 可写文字/公式</span></div></div>';
    return h;
  }

  function resolveMcqAnswer(itemId) {
    var it = byId(state.items || [], 'id', itemId); if (!it || it.answer) return;
    if (!state.cloud || typeof Cloud === 'undefined' || !Cloud.answer) return;
    if (it._ansLoading) return;
    it._ansLoading = true;
    Cloud.answer(itemId).then(function (res) {
      it._ansLoading = false;
      var txt = String((res && res.correctAnswer) || '');
      var m = txt.match(/(?:答案|answer)[^A-Da-d]{0,12}[（(]?\s*([A-D])\b/i) || txt.match(/^\s*[（(]?([A-D])[.、)）]?(?:\s|$)/) || txt.match(/\b([A-D])\b/);
      var letter = m ? String(m[1]).toUpperCase() : '';
      if (letter) {
        it.answer = letter;
        it.updatedAt = new Date().toISOString();
        return DataStore.put('items', it).then(function () {
          renderBrowse();
          toast('已生成正确答案：' + letter, 'ok');
        });
      }
      renderBrowse();
      toast('已生成参考答案，但没识别到选项字母', 'err');
    }).catch(function (e) {
      it._ansLoading = false;
      toast('获取答案失败：' + (e && e.message ? e.message : e), 'err');
    });
  }

  function physGradeResultHTML(it) {
    var subs = (state.submissions || []).filter(function (s) { return s.questionId === it.id && s.grade; });
    if (!subs.length) return '';
    subs.sort(function (a, b) { return String(b.createdAt || '').localeCompare(String(a.createdAt || '')); });
    var g = subs[0].grade || {};
    var h = '<div class="phys-grade-result"><h3 class="pmodal-h3">📝 AI 批改结果</h3>';
    if (typeof g.score === 'number') h += '<div class="phys-grade-score"><b>得分：' + g.score + ' / ' + (g.fullMarks || '?') + '</b></div>';
    if (g.comment) h += '<div class="phys-grade-comment">' + renderMathText(g.comment) + '</div>';
    if ((g.points || []).length) {
      h += '<div class="ms-view">' + g.points.map(function (pt2) {
        var ok = pt2.awarded >= pt2.max;
        return '<div class="ms-view-item' + (ok ? '' : ' missed') + '">' + (ok ? '✓ ' : '✗ ') + renderMathText(pt2.point) + '（' + pt2.awarded + '/' + pt2.max + '）' + (pt2.comment ? ' —— ' + renderMathText(pt2.comment) : '') + '</div>';
      }).join('') + '</div>';
    }
    if (g.standardAnswer) h += '<details class="phys-grade-ans"><summary>参考答案</summary>' + renderMathText(g.standardAnswer) + '</details>';
    h += '</div>';
    return h;
  }

  function physQuestionBlock(it, qno, rTab) {
    var isMCQ = it.questionType === '选择题';
    var stem = it.question || '';
    var parts = [];
    if (!isMCQ) { parts = questionParts(it.question); }
    else if (it.mcqStem) stem = it.mcqStem;
    var h = '<div class="bw-qblock" data-id="' + esc(it.id) + '">';
    h += '<div class="bw-qhead"><h1>Question ' + esc(String(qno || '')) + '</h1></div>';
    h += '<div class="bw-detail"><div class="bw-main">';
    h += '<div class="bw-metarow"><span class="bw-tagtype">' + esc(it.questionType || '大题') + '</span><span class="bw-diff">' + physDifficulty(it) + ' ' + physDots(it.difficulty) + '</span></div>';
    h += '<div class="bw-stem">' + renderMathText(stem) + '</div>' + thumbsHTML(it);
    if (isMCQ) {
      var opts = it.options || [];
      var chosen = (state.physChosen || {})[it.id] || '';
      h += '<div class="bw-optlist">' + opts.map(function (o) { return '<div class="bw-optrow"><b>' + esc(o.key) + '.</b><span>' + renderMathText(o.text) + '</span></div>'; }).join('') + '</div>';
      h += '<div class="bw-mcq"><div class="bw-mcq-label">Choose an answer</div><div class="bw-opts">';
      opts.forEach(function (o) {
        var cls = 'bw-opt';
        if (chosen === o.key) cls += ' chosen';
        if (chosen && it.answer) { if (o.key === it.answer) cls += ' correct'; else if (o.key === chosen) cls += ' wrong'; }
        h += '<button type="button" class="' + cls + '" data-action="phys-choose" data-key="' + esc(o.key) + '" data-id="' + esc(it.id) + '"><b>' + esc(o.key) + '</b></button>';
      });
      h += '</div>';
      if (chosen && it.answer) h += '<div class="bw-mcq-result">' + (chosen === it.answer ? '✅ 回答正确' : '❌ 回答错误，正确答案是 ' + esc(it.answer)) + '</div>';
      else if (chosen) h += '<div class="bw-mcq-result">你选了 ' + esc(chosen) + ' · 正在获取正确答案…</div>';
      h += '</div></div>';
      h += '<aside class="bw-side"><div class="bw-sidebtns"><button class="bw-sidebtn" data-action="phys-ms-open" data-id="' + esc(it.id) + '" data-qno="' + esc(String(qno || '')) + '">📄 Mark Scheme</button></div><div class="bw-sidebody"><p class="muted">点上面的「Mark Scheme」看答案。</p></div></aside>';
    } else {
      h += '</div><aside class="bw-side"><div class="bw-sidebtns">' +
        '<button class="bw-sidebtn" data-action="phys-ms-open" data-id="' + esc(it.id) + '" data-qno="' + esc(String(qno || '')) + '">📄 Mark Scheme</button>' +
        '<button class="bw-sidebtn" data-action="phys-answer-open" data-id="' + esc(it.id) + '" data-qno="' + esc(String(qno || '')) + '">✍️ 答题区</button>' +
        '</div><div class="bw-sidebody"><p class="muted">点上面的「Mark Scheme」看答案，或点「答题区」开始作答。</p></div></aside>';
    }
    h += '</div></div>';
    return h;
  }

  function physInsertFormula(blankEl) {
    if (!blankEl) return;
    var field = makeMathField();
    field.setAttribute('tabindex', '0');
    var wrap = document.createElement('span');
    wrap.className = 'mf-wrap';
    wrap.setAttribute('contenteditable', 'false');
    wrap.appendChild(field);
    blankEl.appendChild(wrap);
    try { field.focus(); } catch (e) {}
    state.lastMathField = field;
    state.physDrafts = state.physDrafts || {};
    state.physDrafts[(blankEl.getAttribute('data-item') || '') + '|' + (blankEl.getAttribute('data-part') || '')] = blankEl.innerHTML;
    showFormulaDock();
  }

  function physDetailHTML(b) {
    var it = byId(state.items || [], 'id', b.qid);
    if (!it) return '<div class="bw-top"><button class="btn" data-action="browse-home">← 返回</button></div><p class="muted">题目不存在（可能已删除）</p>';
    var h = '<div class="bw-top"><button class="btn" data-action="phys-back-list">← 返回题目列表</button><span class="bw-crumb">' + esc(subjectCrumb()) + '</span></div>';
    h += physQuestionBlock(it, b.qno, (state.physOpen || {})[b.qid] || b.rTab || '');
    return h;
  }

  function renderCrumb() {
    var el = $('#crumb'); if (!el) return;
    if (!state.browse) state.browse = { subject: '物理', stage: 'outline' };
    el.classList.remove('hidden');
    var subj = state.browse.subject || '物理';
    var O = curOutline();
    var theme = state.browse.stage === 'list' ? (state.browse.theme || '') : '';
    var sub = state.browse.sub || '';
    var subjects = Object.keys(SUBJ_OUTLINES);
    var th = null; O.forEach(function (t) { if (t.code === theme) th = t; });
    var h = '<button class="crumb-home" data-action="browse-home" title="首页">⌂</button><span class="crumb-sep">/</span>';
    h += '<span class="crumb-pill"><select id="crumb-subject">' + subjects.map(function (s) { return '<option value="' + esc(s) + '"' + (s === subj ? ' selected' : '') + '>' + esc(SUBJ_CRUMBS[s] || s) + '</option>'; }).join('') + '</select></span>';
    h += '<span class="crumb-sep">/</span><span class="crumb-pill"><select id="crumb-theme"><option value="">' + (theme ? '— 切换主题 —' : '▾ 选择主题') + '</option>';
    O.forEach(function (t) { h += '<option value="' + esc(t.code) + '"' + (t.code === theme ? ' selected' : '') + '>' + esc(t.kicker + ' · ' + t.title) + '</option>'; });
    h += '</select></span>';
    h += '<span class="crumb-sep">/</span><span class="crumb-pill"><select id="crumb-sub"' + (theme ? '' : ' disabled') + '><option value="">' + (sub ? '全部子主题' : '▾ 选择子主题') + '</option>';
    if (th) th.subs.forEach(function (s) { h += '<option value="' + esc(s.code) + '"' + (s.code === sub ? ' selected' : '') + '>' + esc(s.name) + '</option>'; });
    h += '</select></span>';
    el.innerHTML = h;
    var sels = el.querySelectorAll('select');
    var ss = sels[0], ts = sels[1], us = sels[2];
    if (ss) ss.addEventListener('change', function () { state.browse = { subject: ss.value, stage: 'outline' }; state.physOpen = {}; if (state.tab !== 'browse') showTab('browse'); else renderCurrent(); });
    if (ts) ts.addEventListener('change', function () { state.browse.theme = ts.value; state.browse.sub = ''; state.browse.stage = ts.value ? 'list' : 'outline'; state.browse.fType = ''; state.browse.fLevel = ''; state.browse.fDone = ''; if (state.tab !== 'browse') showTab('browse'); else renderCurrent(); });
    if (us) us.addEventListener('change', function () { state.browse.sub = us.value; state.browse.stage = 'list'; if (state.tab !== 'browse') showTab('browse'); else renderCurrent(); });
  }

  function closePhysAnswerModal() { var m = $('#phys-answer-modal'); if (m) m.classList.add('hidden'); document.body.style.overflow = ''; document.body.classList.remove('phys-modal-open'); }
  function openPhysAnswerModal(itId, qno, mode) {
    var it = byId(state.items || [], 'id', itId); if (!it) return;
    var modal = $('#phys-answer-modal'); if (!modal) return;
    var left = $('#phys-answer-left'), right = $('#phys-answer-right'), title = $('#phys-answer-title');
    var isMCQ = it.questionType === '选择题';
    var stem = it.question || '';
    if (isMCQ && it.mcqStem) stem = it.mcqStem;
    var parts = isMCQ ? [] : questionParts(it.question);
    state.physModal = { id: itId, qno: qno || '', mode: mode || 'answer' };
    var __isMs = (mode === 'ms');
    if (title) title.textContent = 'Question ' + (qno || '') + ' · ' + (__isMs ? 'Mark Scheme' : '答题区');
    left.innerHTML = '<div class="bw-metarow"><span class="bw-tagtype">' + esc(it.questionType || '大题') + '</span><span class="bw-diff">' + physDifficulty(it) + ' ' + physDots(it.difficulty) + '</span></div>' +
      '<div class="bw-stem">' + renderMathText(stem) + '</div>' + thumbsHTML(it);
    if (__isMs) right.innerHTML = '<h3 class="pmodal-h3">📄 Mark Scheme</h3>' + physMSHTML(it);
    else right.innerHTML = '<h3 class="pmodal-h3">✍️ 答题区</h3>' + physAnswerHTML(it, parts) + physGradeResultHTML(it);
    try { hydrateImages(left); } catch (e) {}
    modal.classList.remove('hidden');
    document.body.style.overflow = 'hidden';
    document.body.classList.add('phys-modal-open');
  }
  function renderBrowse() {
    var root = $('#browse-root'); if (!root) return;
    var b = state.browse || {};
    if (b.stage === 'detail') root.innerHTML = physDetailHTML(b);
    else if (b.stage === 'list') root.innerHTML = physListHTML(b);
    else root.innerHTML = physOutlineHTML();
    try { hydrateImages(root); } catch (e) {}
    renderCrumb();
  }

  function physSubmit(itId) {
    var it = byId(state.items || [], 'id', itId); if (!it) return;
    var boxes = $$('.bw-blank').filter(function (b) { return b.getAttribute('data-item') === itId; });
    var text = boxes.map(function (b) { var v = readAnswerValue(b).trim(); return v ? ('(' + b.getAttribute('data-part') + ') ' + v) : ''; }).filter(Boolean).join('\n');
    if (!text) { toast('先写答案再提交', 'err'); return; }
    var sub = { id: uid(), questionId: it.id, subject: it.subject, questionText: it.question || '', answerText: text, answerImageIds: [], studentName: state.me ? state.me.displayName : '我', status: 'pending', grade: null, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
    DataStore.put('submissions', sub).then(function (saved) {
      sub = saved || sub;
      state.submissions = (state.submissions || []).filter(function (x) { return x.id !== sub.id; }).concat([sub]);
      toast('已提交，AI 批改中…', 'ok');
      if (canAutoGrade()) gradeNow(sub.id); else toast('已提交', 'ok');
    }).catch(function (e) { toast('提交失败：' + (e && e.message ? e.message : e), 'err'); });
  }

  document.addEventListener('click', function (e) { var m = document.getElementById('phys-answer-modal'); if (m && !m.classList.contains('hidden') && e.target === m) { m.classList.add('hidden'); document.body.style.overflow = ''; document.body.classList.remove('phys-modal-open'); } });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') { var m = document.getElementById('phys-answer-modal'); if (m && !m.classList.contains('hidden')) { m.classList.add('hidden'); document.body.style.overflow = ''; document.body.classList.remove('phys-modal-open'); } } });
  document.addEventListener('input', function (e) {
    var t = e.target;
    if (!t || !t.classList || !t.classList.contains('bw-blank')) return;
    state.physDrafts = state.physDrafts || {};
    state.physDrafts[(t.getAttribute('data-item') || '') + '|' + (t.getAttribute('data-part') || '')] = t.innerHTML;
  });

  function renderCurrent() {
    if (state.tab === 'home') renderHome();
    else if (state.tab === 'browse') renderBrowse();
    else if (state.tab === 'items') renderItems();
    else if (state.tab === 'answers') renderAnswers();
    else if (state.tab === 'topics') renderTopics();
    else if (state.tab === 'scheme') renderScheme();
    else if (state.tab === 'inbox') renderInbox();
    else if (state.tab === 'review') { refreshReviewCounts(); renderReviewStage(); }
    else if (state.tab === 'stats') renderStats();
    else if (state.tab === 'settings') { loadGradeConfig(); setTimeout(renderAdminUsers, 300); setTimeout(renderBannedDevices, 500); }
    try { renderCrumb(); } catch (e) {}
  }

  // ======================= 错题列表 =======================
  function clearFilters() {
    state.filters = { subject: '', topic: '', cause: '', status: '', q: '' };
    ['#f-subject', '#f-topic', '#f-cause', '#f-status'].forEach(function (sel) {
      var el = $(sel);
      if (el) el.value = '';
    });
    var q = $('#f-search');
    if (q) q.value = '';
    renderItems();
  }

  function filterItems() {
    var f = state.filters;
    var q = (f.q || '').trim().toLowerCase();
    return state.items.filter(function (it) {
      if (f.subject && it.subject !== f.subject) return false;
      if (f.topic && (it.topics || []).indexOf(f.topic) < 0) return false;
      if (f.cause && (it.causes || []).indexOf(f.cause) < 0) return false;
      if (f.status && statusOf(it.id) !== f.status) return false;
      if (q) {
        var hay = [
          it.question, it.myAnswer, it.correctAnswer, it.note, it.source,
          (it.markScheme || []).map(function (m) { return m.point; }).join(' '),
          (it.topics || []).map(topicName).join(' ')
        ].join(' ').toLowerCase();
        if (hay.indexOf(q) < 0) return false;
      }
      return true;
    }).sort(function (a, b) {
      return String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''));
    });
  }

  function thumbsHTML(it, opts) {
    opts = opts || {};
    var ids = it.imageIds || [];
    if (!ids.length) return '';
    var cls = 'thumbs' + (opts.hidden ? ' hidden' : '');
    var idAttr = opts.id ? ' id="' + esc(opts.id) + '"' : '';
    return '<div class="' + cls + '"' + idAttr + '>' + ids.map(function (id) {
      return '<div class="thumb"><img data-img="' + esc(id) + '" data-action="zoom" alt="题目图片"></div>';
    }).join('') + '</div>';
  }

  /* 某道题下，当前账号的作答记录（云端只看自己的） */
  function mySubmissionsFor(itemId) {
    return (state.submissions || []).filter(function (s) {
      if (s.questionId !== itemId) return false;
      if (state.cloud && state.me && s.ownerId && s.ownerId !== state.me.id) return false;
      return true;
    }).sort(function (a, b) { return String(b.createdAt || '').localeCompare(String(a.createdAt || '')); });
  }

  // 把题干拆成「主题干 / 小题部分」，用于把图片放在主题干下方
  function splitStem(text) {
    var t = String(text || '');
    if (!t) return { stem: '', rest: '' };
    var lines = t.split('\n');
    if (lines.length < 2) return { stem: t, rest: '' };
    var subRe = /^\s*(?:\((?![ivxIVX]\))[a-hA-H]\)|[a-h][\).、]|[A-D]\s*\()/;
    for (var i = 1; i < lines.length; i++) {
      if (subRe.test(lines[i])) return { stem: lines.slice(0, i).join('\n'), rest: lines.slice(i).join('\n') };
    }
    return { stem: t, rest: '' };
  }

  // 识别多小题（a、b、c…），返回 [{label, body}]；选择题的 A/B/C/D 不算
  function questionParts(text) {
    var sp = splitStem(text || '');
    if (!sp.rest) return [];
    var out = [];
    var cur = null;
    sp.rest.split('\n').forEach(function (ln) {
      // 支持 (a) / (d)(i) / a) / a. 等写法（(d)(i) 中间没有空格也要能拆）
      var m = ln.match(/^\s*\(([a-h])\)\s*(.*)$/) ||
              ln.match(/^\s*([a-h])[\).、]\s*(.*)$/) ||
              ln.match(/^\s*([a-h])\s+(.*)$/);
      if (m) {
        cur = { label: m[1], body: m[2] };
        out.push(cur);
      } else if (cur) {
        cur.body += '\n' + ln;
      }
    });
    if (out.length < 2) return [];
    // 只认以小写 a、b 开头的多小题（避免把选择题选项当小题）
    if (out[0].label !== 'a' || out[1].label !== 'b') return [];
    return out.map(function (x) { return { label: x.label, body: String(x.body || '').trim() }; });
  }

  // ---------- 答案公式预览（可点击编辑） ----------
  var MATH_TOKEN_RE = /(\$[^$\n]+\$)|([A-Za-z0-9)\]]\s*\^\s*(?:\{[^}\n]+\}|[A-Za-z0-9+\-]+))|([A-Za-z0-9)\]]\s*_\s*(?:\{[^}\n]+\}|[A-Za-z0-9]+))|((?<![A-Za-z0-9/])(?:[A-Za-z]\d*|\d+[A-Za-z]?)\s*\/\s*(?:[A-Za-z]\d*|\d+)(?![A-Za-z0-9/]))/g;

  function mwEsc(v) { return String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }

  // 把一个公式片段拆成可编辑的小格子
  function mathTokenWidget(token) {
    var m;
    // x^2 / x^{n+1}
    m = token.match(/^([A-Za-z0-9)\]])\s*\^\s*(?:\{([^}]*)\}|([A-Za-z0-9+\-]+))$/);
    if (m) {
      return '<span class="mw" data-kind="sup">' +
        '<input class="mwi mwb" value="' + mwEsc(m[1]) + '" size="2">' +
        '<span class="mwop">^</span>' +
        '<input class="mwi mwe" value="' + mwEsc(m[2] != null ? m[2] : m[3]) + '" size="3">' +
        '</span>';
    }
    // x_2
    m = token.match(/^([A-Za-z0-9)\]])\s*_\s*(?:\{([^}]*)\}|([A-Za-z0-9]+))$/);
    if (m) {
      return '<span class="mw" data-kind="sub">' +
        '<input class="mwi mwb" value="' + mwEsc(m[1]) + '" size="2">' +
        '<span class="mwop">_</span>' +
        '<input class="mwi mwe" value="' + mwEsc(m[2] != null ? m[2] : m[3]) + '" size="3">' +
        '</span>';
    }
    // a/b
    m = token.match(/^([A-Za-z0-9)\]]+)\s*\/\s*([A-Za-z0-9)\]]+)$/);
    if (m) {
      return '<span class="mw mwf" data-kind="frac">' +
        '<span class="mwfrac">' +
        '<input class="mwi mwn" value="' + mwEsc(m[1]) + '" size="3">' +
        '<span class="mwline"></span>' +
        '<input class="mwi mwd" value="' + mwEsc(m[2]) + '" size="3">' +
        '</span></span>';
    }
    // $...$ LaTeX
    m = token.match(/^\$([^$]+)\$$/);
    if (m) {
      return '<span class="mw mwl" data-kind="tex">' +
        '<input class="mwi mwt" value="' + mwEsc(m[1]) + '" size="8">' +
        '<span class="mtexpreview"></span>' +
        '</span>';
    }
    return esc(token);
  }

  // ---------- 富文本答题框（框内直接显示公式） ----------
  // ---------- Word 式公式框 ----------
  // ---------- 底部公式符号栏 ----------
  var DOCK_CATS = [
    { id: 'math', label: '基础数学', keys: ['±', '∞', '=', '≠', '≈', '≡', '≤', '≥', '<', '>', '×', '÷', '!', '%', '°', '°C', '°F', 'Δ', '∇', '∂', '√', '∛', '∜', '∪', '∩', '∅', '∈', '∉', '∋', '∀', '∃', '≪', '≫', '∓', '≅', '≃', '⅀', 'ⅅ'] },
    { id: 'greek', label: '希腊字母', keys: ['α', 'β', 'γ', 'δ', 'ε', 'ε', 'ζ', 'η', 'θ', 'ϑ', 'ι', 'κ', 'λ', 'μ', 'ν', 'ξ', 'ο', 'π', 'ϖ', 'ρ', 'ϱ', 'σ', 'ς', 'τ', 'υ', 'φ', 'ϕ', 'χ', 'ψ', 'ω', 'Γ', 'Δ', 'Θ', 'Λ', 'Ξ', 'Π', 'Σ', 'Φ', 'Ψ', 'Ω'] },
    { id: 'letters', label: '字母', keys: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l', 'm', 'n', 'o', 'p', 'q', 'r', 's', 't', 'u', 'v', 'w', 'x', 'y', 'z', 'A', 'B', 'C', 'F', 'I', 'K', 'M', 'N', 'P', 'R', 'T', 'V', 'W', 'X', 'Y', 'Z'] },
    { id: 'ops', label: '运算符', keys: ['+', '−', '×', '÷', '±', '∓', '=', '≠', '≈', '≡', '≤', '≥', '≪', '≫', '∝', '⇔', '⇒', '∴', '∵', '∧', '∨', '¬', '⊕', '⊗', '⊙', '∗', '·', '∘'] },
    { id: 'arrows', label: '箭头', keys: ['→', '←', '↑', '↓', '↔', '⇄', '⇒', '⇐', '⇔', '↦', '↩', '↪', '⟶', '⟵', '⟹', '⟸', '⌦', '⤳', '⇀', '⇁'] },
    { id: 'units', label: '单位', keys: ['K', 'mol', 'dm', 'cm', 'mm', 'm', 's', 'min', 'kg', 'g', 'J', 'kJ', 'N', 'Pa', 'kPa', 'V', 'A', 'W', 'Hz', 'C', 'mol dm-3', 'g cm-3', 'm s-1', 'm s-2'] },
    { id: 'struct', label: '结构', groups: [
      { title: '分式', items: [
        { tex: '\\frac{}{}', label: '分式' },
        { tex: '\\dfrac{}{}', label: '大分式' },
        { tex: '\\tfrac{}{}', label: '小分式' },
        { tex: 'a/b', label: '斜线分式' }
      ] },
      { title: '上下标', items: [
        { tex: '^{}', label: '上标' },
        { tex: '_{}', label: '下标' },
        { tex: '{}_{}^{}', label: '上下标' },
        { tex: '{}_{}^{}', label: '左右上下标' }
      ] },
      { title: '根式', items: [
        { tex: '\\sqrt{}', label: '平方根' },
        { tex: '\\sqrt[3]{}', label: '三次根' },
        { tex: '\\sqrt[n]{}', label: 'n 次根' }
      ] },
      { title: '积分', items: [
        { tex: '\\int_{}^{}', label: '单重积分' },
        { tex: '\\iint_{}^{}', label: '二重积分' },
        { tex: '\\iiint_{}^{}', label: '三重积分' },
        { tex: '\\oint_{}^{}', label: '围道积分' }
      ] },
      { title: '大型运算符', items: [
        { tex: '\\sum_{}^{}', label: '求和' },
        { tex: '\\prod_{}^{}', label: '连乘' },
        { tex: '\\bigcup_{}^{}', label: '并集' },
        { tex: '\\bigcap_{}^{}', label: '交集' },
        { tex: '\\bigvee_{}^{}', label: '析取' },
        { tex: '\\bigwedge_{}^{}', label: '合取' }
      ] },
      { title: '括号', items: [
        { tex: '\\left( \\right)', label: '圆括号' },
        { tex: '\\left[ \\right]', label: '方括号' },
        { tex: '\\left\\{ \\right\\}', label: '花括号' },
        { tex: '\\left| \\right|', label: '绝对值' },
        { tex: '\\left\\langle \\right\\rangle', label: '尖括号' }
      ] },
      { title: '函数', items: [
        { tex: '\\sin\\left( \\right)', label: 'sin' },
        { tex: '\\cos\\left( \\right)', label: 'cos' },
        { tex: '\\tan\\left( \\right)', label: 'tan' },
        { tex: '\\log_{}\\left( \\right)', label: 'log' },
        { tex: '\\ln\\left( \\right)', label: 'ln' },
        { tex: 'e^{}', label: 'e 的指数' }
      ] },
      { title: '极限与对数', items: [
        { tex: '\\lim_{ \\to }', label: '极限' },
        { tex: '\\limsup_{}', label: '上极限' },
        { tex: '\\liminf_{}', label: '下极限' },
        { tex: '\\log_{}', label: '对数' }
      ] },
      { title: '标注符号', items: [
        { tex: '\\hat{}', label: '帽子' },
        { tex: '\\bar{}', label: '横线' },
        { tex: '\\vec{}', label: '矢量' },
        { tex: '\\dot{}', label: '点' },
        { tex: '\\ddot{}', label: '双点' },
        { tex: '\\tilde{}', label: '波浪' },
        { tex: '\\overline{}', label: '上划线' },
        { tex: '\\underline{}', label: '下划线' }
      ] },
      { title: '矩阵', items: [
        { tex: '\\begin{pmatrix} & \\\\ & \\end{pmatrix}', label: '2×2 圆括号' },
        { tex: '\\begin{bmatrix} & \\\\ & \\end{bmatrix}', label: '2×2 方括号' },
        { tex: '\\begin{vmatrix} & \\\\ & \\end{vmatrix}', label: '2×2 行列式' },
        { tex: '\\begin{pmatrix} & & \\\\ & & \\\\ & & \\end{pmatrix}', label: '3×3' },
        { tex: '\\begin{pmatrix} 1 & 0 \\\\ 0 & 1 \\end{pmatrix}', label: '单位矩阵' }
      ] },
      { title: '省略号', items: [
        { tex: '\\cdots', label: '⋯' },
        { tex: '\\ldots', label: '…' },
        { tex: '\\vdots', label: '⋮' },
        { tex: '\\ddots', label: '⋱' }
      ] }
    ] }
  ];

  var DOCK_ACTIVE = 'math';

  function renderFormulaDock() {
    var box = $('#fd-inner');
    if (!box) return;
    var cat = null;
    for (var i = 0; i < DOCK_CATS.length; i++) if (DOCK_CATS[i].id === DOCK_ACTIVE) cat = DOCK_CATS[i];
    if (!cat) cat = DOCK_CATS[0];

    var tabs = DOCK_CATS.map(function (c) {
      return '<button type="button" class="fd-tab' + (c.id === DOCK_ACTIVE ? ' active' : '') + '" data-dock-cat="' + c.id + '">' + esc(c.label) + '</button>';
    }).join('');

    if (cat.groups) {
      var html = '';
      cat.groups.forEach(function (g) {
        html += '<div class="fd-group-title">' + esc(g.title) + '</div><div class="fd-tpl-grid">';
        g.items.forEach(function (it) {
          var preview = '';
          var texPrev = String(it.tex).replace(/\{\}/g, '{\\square}').replace(/&(\s*)&/g, '&{\\square}$1&');
          try { preview = safeMathHTML('$' + texPrev + '$'); } catch (e) { preview = esc(it.label); }
          if (!preview || !preview.trim()) preview = esc(it.label);
          html += '<button type="button" class="fd-tpl" data-dock-tex="' + encodeURIComponent(it.tex) + '" title="' + esc(it.label) + '">' + preview + '</button>';
        });
        html += '</div>';
      });
      box.innerHTML = '<div class="fd-tabs">' + tabs + '<span class="grow"></span><button type="button" class="fd-close" data-dock-close="1">✕ 收起</button></div>' + html;
      return;
    }

    var grid = '';
    if (cat.keys) {
      grid = cat.keys.map(function (k) {
        return '<button type="button" class="fd-sym" data-dock-key="' + esc(k) + '">' + esc(k) + '</button>';
      }).join('');
    }
    if (cat.structs) {
      grid = cat.structs.map(function (st) {
        return '<button type="button" class="fd-struct" data-dock-struct="' + esc(st.k) + '">' + esc(st.label) + '</button>';
      }).join('');
    }

    box.innerHTML =
      '<div class="fd-tabs">' + tabs +
        '<span class="grow"></span>' +
        '<button type="button" class="fd-close" data-dock-close="1">✕ 收起</button>' +
      '</div>' +
      '<div class="fd-grid">' + grid + '</div>';
  }

  function showFormulaDock() {
    renderFormulaDock();
    var dock = $('#formula-dock');
    if (dock) dock.classList.remove('hidden');
    document.body.classList.add('has-dock');
  }

  function hideFormulaDock() {
    var dock = $('#formula-dock');
    if (dock) dock.classList.add('hidden');
    document.body.classList.remove('has-dock');
  }

  function activeMathField() {
    var ae = document.activeElement;
    if (ae && ae.tagName === 'MATH-FIELD') { state.lastMathField = ae; return ae; }
    if (state.lastMathField && document.body.contains(state.lastMathField)) return state.lastMathField;
    if (ae && ae.classList && ae.classList.contains('mf-src')) return ae.closest('.mathfield');
    if (ae && ae.classList && ae.classList.contains('mathfield')) return ae;
    var sel = window.getSelection();
    if (!sel || !sel.rangeCount) return null;
    var node = sel.getRangeAt(0).startContainer;
    var el = node.nodeType === 1 ? node : node.parentNode;
    return el && el.closest ? el.closest('.mathfield') : null;
  }

  function insertLatexIntoField(field, tex) {
    if (!field || !tex) return false;
    try { field.focus(); } catch (e) {}
    if (field.tagName === 'MATH-FIELD') {
      // 优先用 MathLive 的插入接口（会自动生成可编辑空位）
      try {
        var before = String(field.value || '');
        field.insert(tex);
        var after = String(field.value || '');
        if (after && after !== before) {
          setTimeout(function () {
            try { field.focus(); } catch (e2) {}
            try { field.executeCommand('moveToNextPlaceholder'); } catch (e3) {}
          }, 30);
          return true;
        }
      } catch (e) {}
      // 兜底：直接写值
      try {
        var cur = String(field.value || '');
        field.value = cur ? (cur + tex) : tex;
        setTimeout(function () { try { field.focus(); } catch (e2) {} }, 30);
        return true;
      } catch (e) { return false; }
    }
    try {
      field.textContent = (field.textContent || '') + tex;
      field.setAttribute('data-tex', field.textContent);
      return true;
    } catch (e) { return false; }
  }

  function dockInsertText(field, txt) {
    if (field && field.querySelector) {
      var ta = field.querySelector('.mf-input');
      if (ta) {
        ta.focus();
        var v = ta.value || '';
        var pos = (typeof ta.selectionStart === 'number') ? ta.selectionStart : v.length;
        ta.value = v.slice(0, pos) + txt + v.slice(typeof ta.selectionEnd === 'number' ? ta.selectionEnd : v.length);
        var np = pos + txt.length;
        try { ta.selectionStart = ta.selectionEnd = np; } catch (e) {}
        updateMathFieldRender(field);
        return;
      }
    }
    if (field && field.tagName === 'MATH-FIELD') {
      try { field.focus(); field.insert(txt); return; } catch (e) {}
    }
    field.focus();
    var sel = window.getSelection();
    if (!sel || !sel.rangeCount || !field.contains(sel.getRangeAt(0).startContainer)) {
      field.appendChild(document.createTextNode(txt));
      return;
    }
    var r = sel.getRangeAt(0);
    r.deleteContents();
    var tn = document.createTextNode(txt);
    r.insertNode(tn);
    var nr = document.createRange();
    nr.setStart(tn, tn.nodeValue.length); nr.collapse(true);
    sel.removeAllRanges(); sel.addRange(nr);
  }

  function dockInsertStruct(field, kind) {
    if (field && field.querySelector) {
      var ta2 = field.querySelector('.mf-input');
      if (ta2) {
        var ins = { frac: '/', sup: '^', sub: '_', sqrt: '\\sqrt{}', int: '\\int ', sum: '\\sum ', lim: '\\lim ', paren: '()', matrix: '[]' }[kind] || '/';
        dockInsertText(field, ins);
        return;
      }
    }
    if (field && field.tagName === 'MATH-FIELD') {
      var cmds = { frac: 'insertFraction', sup: 'addSuperscript', sub: 'addSubscript', sqrt: 'insertSquareRoot', int: 'insertIntegral', sum: 'insertSum', lim: 'insertLimit', paren: 'insertLeftRight', matrix: 'insertMatrix' };
      var cmd = cmds[kind] || 'insertFraction';
      try { field.focus(); field.executeCommand(cmd); return; } catch (e) {}
    }
    field.focus();
    var sel = window.getSelection();
    var r = (sel && sel.rangeCount && field.contains(sel.getRangeAt(0).startContainer)) ? sel.getRangeAt(0) : null;
    var node = null;
    if (kind === 'frac') {
      node = document.createElement('span');
      node.className = 'mfrac';
      var nu = document.createElement('span'); nu.className = 'fnum';
      var de = document.createElement('span'); de.className = 'fden'; de.textContent = '';
      node.appendChild(nu); node.appendChild(de);
    } else if (kind === 'sup') { node = document.createElement('sup'); }
    else if (kind === 'sub') { node = document.createElement('sub'); }
    else if (kind === 'sqrt') { node = document.createElement('span'); node.innerHTML = '√<span class="mf-paren">(</span><span class="mf-slot"></span><span class="mf-paren">)</span>'; }
    else if (kind === 'int') { node = document.createElement('span'); node.innerHTML = '∫<span class="mf-slot"></span>d<span class="mf-slot"></span>'; }
    else if (kind === 'sum') { node = document.createElement('span'); node.innerHTML = '∑<span class="mf-slot"></span>'; }
    else if (kind === 'lim') { node = document.createElement('span'); node.innerHTML = 'lim<span class="mf-slot"></span>'; }
    else if (kind === 'paren') { node = document.createElement('span'); node.innerHTML = '(<span class="mf-slot"></span>)'; }
    else if (kind === 'matrix') { node = document.createElement('span'); node.innerHTML = '[<span class="mf-slot"></span>; <span class="mf-slot"></span>]'; }
    if (!node) return;
    if (r) { r.deleteContents(); r.insertNode(node); }
    else field.appendChild(node);
    // 光标放到第一个可编辑槽里
    var slot = node.querySelector ? node.querySelector('.mf-slot') : null;
    var target = slot || node;
    var nr = document.createRange();
    nr.setStart(target, 0); nr.collapse(true);
    if (sel) { sel.removeAllRanges(); sel.addRange(nr); }
  }

  var MATHLIVE_READY = false;
  function ensureMathLiveLoaded() {
    if (MATHLIVE_READY) return;
    if (window.customElements && window.customElements.get('math-field')) { MATHLIVE_READY = true; return; }
    if (state._mfLoading) return;
    state._mfLoading = true;
    var tries = 0;
    function attempt() {
      tries++;
      var sc = document.createElement('script');
      sc.src = 'js/mathlive.min.js?v=' + Date.now();
      sc.onload = function () {
        try { initMathLive(); } catch (e) {}
        if (window.customElements && window.customElements.get('math-field')) MATHLIVE_READY = true;
      };
      sc.onerror = function () {
        if (tries < 3) setTimeout(attempt, 800);
      };
      document.head.appendChild(sc);
    }
    attempt();
  }

  function initMathLive() {
    if (MATHLIVE_READY) return;
    if (typeof window.MathLive === 'undefined') return;
    MATHLIVE_READY = true;
    try {
      window.MathLive.fontsDirectory = 'css/fonts/';
      window.MathLive.platform = 'desktop';
      if (window.mathVirtualKeyboard) window.mathVirtualKeyboard.layouts = ['numeric', 'symbols', 'alphabetic', 'greek'];
    } catch (e) {}
  }

  var MATHLIVE_INIT = false;
  function initMathLive() {
    if (MATHLIVE_INIT) return;
    if (typeof window.MathfieldElement === 'undefined') return;
    MATHLIVE_INIT = true;
    try {
      window.MathfieldElement.fontsDirectory = 'css/fonts/';
      window.MathfieldElement.soundsDirectory = null;
    } catch (e) {}
  }

  function makeMathField() {
    initMathLive();
    if (typeof window.MathfieldElement === 'undefined') {
      var span = document.createElement('span');
      span.className = 'mathfield mathfield-plain';
      span.setAttribute('contenteditable', 'true');
      span.setAttribute('data-ph', '在此处键入公式');
      return span;
    }
    var mf = document.createElement('math-field');
    mf.className = 'mathfield';
    mf.setAttribute('smart-fence', '');
    mf.setAttribute('virtual-keyboard-mode', 'manual');
    return mf;
  }

  // 把原始写法转成 LaTeX
  // 按规则把用户输入转成 LaTeX 结构：
  //  1) a^(1/2)  -> 整个括号是指数
  //  2) a^1/2    -> 只有 1 是指数，再除以 2
  //  3) 空格后接符号（如 "a+b /2"）-> 前面整段作为一组
  function smartLatex(raw) {
    var src = String(raw || '').replace(/\u00a0/g, ' ').trim();
    if (!src) return '';

    function readGroup(str, i) { // str[i] === '('
      var depth = 0, start2 = i;
      for (; i < str.length; i++) {
        if (str[i] === '(') depth++;
        else if (str[i] === ')') { depth--; if (depth === 0) return { inner: str.slice(start2 + 1, i), next: i + 1 }; }
      }
      return { inner: str.slice(start2 + 1), next: str.length };
    }
    function atom(str, i) {
      var ch = str[i];
      if (i >= str.length || ch == null) return { tex: '', next: i };
      if (ch === '(') {
        var g = readGroup(str, i);
        return { tex: '\\left(' + smartLatex(g.inner) + '\\right)', next: g.next };
      }
      if (ch === '\\') { // 反斜杠命令整体保留
        var j = i + 1;
        while (j < str.length && /[A-Za-z]/.test(str[j])) j++;
        return { tex: str.slice(i, j), next: j };
      }
      return { tex: ch, next: i + 1 };
    }
    function withScript(base, str, i) { // base 后可能有 ^ / _
      var tex = base;
      while (i < str.length && (str[i] === '^' || str[i] === '_')) {
        var mark = str[i] === '^' ? '^' : '_';
        i++;
        var script = '';
        if (i >= str.length || str[i] == null) {
          tex += mark + '{}';
          break;
        }
        if (str[i] === '(') {
          // 括号：整个括号内容作为指数/下标
          var g = readGroup(str, i);
          script = smartLatex(g.inner);
          i = g.next;
        } else if (/[0-9]/.test(str[i] || '')) {
          // 连续数字整体作为指数（如 a^12）
          var num = '';
          while (i < str.length && /[0-9.]/.test(str[i])) { num += str[i]; i++; }
          script = num;
        } else {
          var e = atom(str, i);
          script = e.tex;
          i = e.next;
        }
        tex += mark + '{' + script + '}';
      }
      return { tex: tex, next: i };
    }

    function term(str) {
      var out = '', i = 0;
      while (i < str.length) {
        var a = atom(str, i);
        var b = withScript(a.tex, str, a.next);
        i = b.next;
        // 紧跟着的 / 只作用于当前这个原子
        if (str[i] === '/') {
          if (i + 1 >= str.length) { out += b.tex + '/'; i++; continue; }
          var c = atom(str, i + 1);
          var c2 = withScript(c.tex, str, c.next);
          i = c2.next;
          out += '\\frac{' + b.tex + '}{' + c2.tex + '}';
        } else {
          out += b.tex;
        }
      }
      return out;
    }

    // 先按空格切分；以运算符开头的片段表示"前面整段作为一组"
    var parts = src.split(/\s+/).filter(Boolean);
    var built = '';
    parts.forEach(function (part) {
      var m = part.match(/^([+\-*\/=×÷])([\s\S]*)$/);
      if (m) {
        var op = m[1], rest = m[2];
        var restTex = term(rest);
        if (op === '/' && rest) built = '\\frac{' + built + '}{' + restTex + '}';
        else if (op === '×' || op === '*') built = built + ' \\cdot ' + restTex;
        else if (op === '÷') built = '\\frac{' + built + '}{' + restTex + '}';
        else built = built + ' ' + op + ' ' + restTex;
      } else {
        built = built ? (built + ' ' + term(part)) : term(part);
      }
    });
    return built.replace(/\s+/g, ' ').trim();
  }

  function rawToLatex(raw) {
    return smartLatex(raw);
  }

  function enterMathEditing(field) {
    if (!field) return;
    field.classList.add('editing');
    var input = field.querySelector('.mf-input');
    if (input) {
      input.style.display = 'block';
      setTimeout(function () { try { input.focus(); } catch (e) {} }, 20);
    }
  }

  function leaveMathEditing(field) {
    if (!field) return;
    field.classList.remove('editing');
    var input = field.querySelector('.mf-input');
    if (input) input.style.display = '';
    updateMathFieldRender(field);
  }

  function updateMathFieldRender(field) {
    if (!field) return;
    if (field.tagName === 'MATH-FIELD') return;
    field.setAttribute('data-tex', field.textContent || '');
  }

  function restyleMathField(field) {
    // 字体已由 CSS 统一，无需重建 DOM（避免破坏已转换的上标/分数）
    return;
  }

  function fieldTex(field) {
    if (!field) return '';
    if (field.tagName === 'MATH-FIELD') {
      try { return field.getValue('latex') || field.value || ''; } catch (e) { return field.value || ''; }
    }
    return rawToLatex(field.textContent || '');
  }

  function insertFieldInPart(itemId, partLabel) {
    var card = document.querySelector('article.item-card[data-id="' + itemId + '"]');
    var box = partLabel ? (card ? card.querySelector('.inline-answer-text[data-part="' + partLabel + '"]') : null) : null;
    if (!box && card) box = card.querySelector('.inline-answer-text.rich-answer');
    if (!box && card) box = card.querySelector('.rich-answer');
    if (!box) {
      var boxes = $$('.rich-answer');
      box = boxes[boxes.length - 1] || null;
    }
    if (!box) return false;
    box.focus();
    var field = makeMathField();
    field.setAttribute('tabindex', '0');
    var wrap = document.createElement('span');
    wrap.className = 'mf-wrap';
    wrap.setAttribute('contenteditable', 'false');
    wrap.appendChild(field);
    var sel = window.getSelection();
    if (sel && sel.rangeCount && box.contains(sel.getRangeAt(0).startContainer)) {
      var r = sel.getRangeAt(0);
      r.deleteContents();
      r.insertNode(wrap);
    } else {
      box.appendChild(wrap);
    }
    var srcEl = field.querySelector ? (field.querySelector('.mf-input') || field) : field;
    var nr = document.createRange();
    nr.setStart(srcEl || field, 0); nr.collapse(true);
    if (sel) { sel.removeAllRanges(); sel.addRange(nr); }
    if (srcEl) { try { srcEl.focus(); } catch (e) {} }
    enterMathEditing(field);
    showFormulaDock();
    updateMathFieldRender(field);
    return true;
  }

  function insertMathFieldAtCaret() {
    var sel = window.getSelection();
    var host = sel && sel.rangeCount ? sel.getRangeAt(0).startContainer : null;
    var rich = host ? (host.nodeType === 1 ? host.closest('.rich-answer') : host.parentNode.closest('.rich-answer')) : null;
    if (!rich) {
      var boxes = $$('.rich-answer');
      rich = boxes[boxes.length - 1] || null;
    }
    if (!rich) return false;
    rich.focus();
    var field = makeMathField();
    field.setAttribute('tabindex', '0');
    var wrap = document.createElement('span');
    wrap.className = 'mf-wrap';
    wrap.setAttribute('contenteditable', 'false');
    wrap.appendChild(field);
    var range = null;
    if (sel && sel.rangeCount && rich.contains(sel.getRangeAt(0).startContainer)) range = sel.getRangeAt(0);
    if (range) {
      range.deleteContents();
      range.insertNode(field);
    } else {
      rich.appendChild(field);
    }
    var srcEl2 = field.querySelector ? (field.querySelector('.mf-input') || field) : field;
    var nr = document.createRange();
    nr.setStart(srcEl2 || field, 0); nr.collapse(true);
    if (sel) { sel.removeAllRanges(); sel.addRange(nr); }
    if (srcEl2) srcEl2.focus();
    enterMathEditing(field);
    return true;
  }

  // 公式框里：打字后按空格 → 把 x^2 / x_2 / a/b 渲染成上标/下标/分数
  function fieldConvertBeforeSpace(field) {
    var sel = window.getSelection();
    if (!sel || !sel.rangeCount) return false;
    var range = sel.getRangeAt(0);
    var node = range.startContainer;
    if (node.nodeType !== 3 || !field.contains(node)) return false;
    var off = range.startOffset;
    var before = node.nodeValue.slice(0, off);
    var m = before.match(/(\S+)$/);
    if (!m) return false;
    var tok = m[1];
    if (!/[\^_\/]/.test(tok)) return false;
    var tex = smartLatex(tok);
    if (!tex || tex === tok) return false;

    var start = off - tok.length;
    var r = document.createRange();
    r.setStart(node, start);
    r.setEnd(node, off);
    r.deleteContents();
    var chip = makeMathChip(tex);
    chip.className = 'mathchip mathchip-inline';
    r.insertNode(chip);
    var space = document.createTextNode(' ');
    chip.parentNode.insertBefore(space, chip.nextSibling);
    var nr = document.createRange();
    nr.setStart(space, 1); nr.collapse(true);
    sel.removeAllRanges(); sel.addRange(nr);
    updateMathFieldRender(field);
    return true;
  }

  function makeMathChip(tex) {
    var span = document.createElement('span');
    span.className = 'mathchip';
    span.setAttribute('contenteditable', 'false');
    span.setAttribute('data-tex', tex);
    var html = '';
    try { html = renderMathText('$' + tex + '$'); } catch (e) { html = esc(tex); }
    span.innerHTML = html || ('$' + esc(tex) + '$');
    return span;
  }

  function serializeRich(el) {
    var out = '';
    Array.prototype.slice.call(el.childNodes).forEach(function (node) {
      if (node.nodeType === 3) { out += node.nodeValue; return; }
      if (node.nodeType !== 1) return;
      if (node.querySelector && node.querySelector('math-field')) {
        out += '$' + fieldTex(node.querySelector('math-field')) + '$';
      } else if (node.tagName === 'MATH-FIELD') {
        out += '$' + fieldTex(node) + '$';
      } else if (node.classList && node.classList.contains('mathfield')) {
        out += '$' + fieldTex(node) + '$';
      } else if (node.classList && node.classList.contains('mathchip')) {
        out += '$' + (node.getAttribute('data-tex') || '') + '$';
      } else if (node.tagName === 'BR') {
        out += '\n';
      } else if (node.tagName === 'DIV' || node.tagName === 'P') {
        out += '\n' + serializeRich(node);
      } else {
        out += node.textContent;
      }
    });
    return out.replace(/\u00a0/g, ' ');
  }

  function readAnswerValue(el) {
    if (!el) return '';
    if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') return String(el.value || '');
    return serializeRich(el);
  }

  function insertChipAtCaret(el, tex) {
    el.focus();
    var chip = makeMathChip(tex);
    var space = document.createTextNode(' ');
    var sel = window.getSelection();
    var range = null;
    if (sel && sel.rangeCount && el.contains(sel.getRangeAt(0).startContainer)) range = sel.getRangeAt(0);
    if (range) {
      range.deleteContents();
      range.insertNode(chip);
      chip.parentNode.insertBefore(space, chip.nextSibling);
      var nr = document.createRange();
      nr.setStart(space, 1); nr.collapse(true);
      sel.removeAllRanges(); sel.addRange(nr);
    } else {
      el.appendChild(chip);
      el.appendChild(space);
    }
  }

  function richConvertBeforeSpace(el) {
    var sel = window.getSelection();
    if (!sel || !sel.rangeCount) return false;
    var range = sel.getRangeAt(0);
    var node = range.startContainer;
    if (node.nodeType !== 3) return false;
    var off = range.startOffset;
    var text = node.nodeValue.slice(0, off);
    var m = text.match(/([A-Za-z0-9)\]]+(?:\^\{?[A-Za-z0-9+\-]+\}?|_\{?[A-Za-z0-9]+\}?|\/[A-Za-z0-9)\]]+))$/);
    if (!m) return false;
    var latex = quickLatexFrom(m[0]);
    if (!latex) return false;
    var tex = latex.replace(/^\$/, '').replace(/\$$/, '');
    var start = off - m[0].length;
    var r = document.createRange();
    r.setStart(node, start);
    r.setEnd(node, off);
    r.deleteContents();
    var chip = makeMathChip(tex);
    r.insertNode(chip);
    var space = document.createTextNode(' ');
    chip.parentNode.insertBefore(space, chip.nextSibling);
    var nr = document.createRange();
    nr.setStart(space, 1); nr.collapse(true);
    sel.removeAllRanges(); sel.addRange(nr);
    return true;
  }

  function mathPreviewHTML(raw) {
    var txt = String(raw || '');
    var out = '';
    var last = 0;
    var m;
    MATH_TOKEN_RE.lastIndex = 0;
    while ((m = MATH_TOKEN_RE.exec(txt)) !== null) {
      if (m.index > last) out += esc(txt.slice(last, m.index));
      out += mathTokenWidget(m[0]);
      last = m.index + m[0].length;
    }
    if (last < txt.length) out += esc(txt.slice(last));
    return out;
  }

  // 从预览 DOM 还原成文本
  function serializeMathPreview(box) {
    var out = '';
    Array.prototype.slice.call(box.childNodes).forEach(function (node) {
      if (node.nodeType === 3) { out += node.nodeValue; return; }
      if (node.nodeType !== 1) return;
      var kind = node.getAttribute('data-kind');
      if (!kind) { out += node.textContent; return; }
      var inputs = node.querySelectorAll('input');
      var vals = Array.prototype.map.call(inputs, function (i) { return i.value; });
      if (kind === 'sup') out += (vals[0] || '') + '^' + (vals[1] || '');
      else if (kind === 'sub') out += (vals[0] || '') + '_' + (vals[1] || '');
      else if (kind === 'frac') out += (vals[0] || '') + '/' + (vals[1] || '');
      else if (kind === 'tex') out += '$' + (vals[0] || '') + '$';
    });
    return out;
  }

  function updateTexPreviews(box) {
    Array.prototype.slice.call(box.querySelectorAll('.mw[data-kind="tex"]')).forEach(function (w) {
      var input = w.querySelector('input');
      var prev = w.querySelector('.mtexpreview');
      if (!input || !prev) return;
      try { prev.innerHTML = safeMathHTML('$' + input.value + '$'); } catch (e) {}
    });
  }

  // 输入 x^2 后按空格 → 自动变成 $x^{2}$（预览显示 x²）
  var QUICK_LATEX_RE = /([A-Za-z0-9)\]]+)\^\{([^}]*)\}|([A-Za-z0-9)\]]+)\^([A-Za-z0-9+\-]+)|([A-Za-z0-9)\]]+)_\{([^}]*)\}|([A-Za-z0-9)\]]+)_([A-Za-z0-9]+)|([A-Za-z0-9)\]]+)\/([A-Za-z0-9)\]]+)$/;

  function quickLatexFrom(tok) {
    var m;
    m = tok.match(/^([A-Za-z0-9)\]]+)\^\{?([^{}]+)\}?$/);
    if (m) return '$' + m[1] + '^{' + m[2] + '}$';
    m = tok.match(/^([A-Za-z0-9)\]]+)_\{?([^{}]+)\}?$/);
    if (m) return '$' + m[1] + '_{' + m[2] + '}$';
    m = tok.match(/^([A-Za-z0-9)\]]+)\/([A-Za-z0-9)\]]+)$/);
    if (m) return '$\\frac{' + m[1] + '}{' + m[2] + '}$';
    return null;
  }

  function convertBeforeSpace(ta) {
    var val = String(ta.value || '');
    var pos = ta.selectionStart;
    if (typeof pos !== 'number') return false;
    var before = val.slice(0, pos);
    var m = before.match(/(\$[^$]*\$|[A-Za-z0-9)\]]+(?:\^\{?[A-Za-z0-9+\-]+\}?|_\{?[A-Za-z0-9]+\}?|\/[A-Za-z0-9)\]]+))$/);
    if (!m) return false;
    var tok = m[0];
    if (tok.charAt(0) === '$') return false;
    var latex = quickLatexFrom(tok);
    if (!latex) return false;
    ta.value = before.slice(0, pos - tok.length) + latex + ' ' + val.slice(pos);
    var newPos = pos - tok.length + latex.length + 1;
    ta.selectionStart = ta.selectionEnd = newPos;
    return true;
  }

  function refreshAnswerPreview(ta) {
    if (!ta) return;
    var host = ta.parentNode;
    if (!host) return;
    var box = host.querySelector('.answer-preview');
    if (!box) return;
    var val = String(ta.value || '').trim();
    if (!val) { box.innerHTML = '<span class="muted">公式会实时显示在这里；点格子里的字母/数字可直接修改</span>'; return; }
    box.innerHTML = mathPreviewHTML(val);
    updateTexPreviews(box);
  }

  function refreshAllAnswerPreviews() {
    $$('.inline-answer-text').forEach(function (ta) { refreshAnswerPreview(ta); });
  }

  function openMathTokenEditor(raw, ta) {
    state.mtokenCtx = { ta: ta, raw: String(raw || '') };
    var input = $('#mtoken-input');
    if (input) input.value = String(raw || '');
    var prev = $('#mtoken-preview');
    if (prev) {
      try { prev.innerHTML = safeMathHTML(String(raw || '')); } catch (e) { prev.textContent = raw; }
    }
    showModal('modal-math-token');
    if (input) setTimeout(function () { input.focus(); input.select(); }, 60);
  }

  function saveMathToken() {
    var ctx = state.mtokenCtx;
    var input = $('#mtoken-input');
    if (!ctx || !input) return;
    var next = input.value;
    if (ctx.chip) {
      ctx.chip.setAttribute('data-tex', next);
      try { ctx.chip.innerHTML = safeMathHTML('$' + next + '$'); } catch (e) { ctx.chip.textContent = next; }
      closeModal('modal-math-token');
      toast('公式已更新', 'ok');
      return;
    }
    var ta = ctx.ta;
    if (ta) {
      var val = String(ta.value || '');
      var at = val.indexOf(ctx.raw);
      if (at < 0) at = val.indexOf(ctx.raw.trim());
      if (at >= 0) ta.value = val.slice(0, at) + next + val.slice(at + ctx.raw.length);
      else ta.value = val + next;
      refreshAnswerPreview(ta);
    }
    closeModal('modal-math-token');
    toast('公式已更新', 'ok');
  }

  function partActionsHTML(it, label) {
    return '<div class="part-actions">' +
      '<label class="btn tiny">📷 手写/绘图<input type="file" class="part-file" accept="image/*" multiple data-id="' + esc(it.id) + '" data-part="' + esc(label) + '" hidden></label>' +
      '<button class="btn tiny" data-action="part-formula" data-id="' + esc(it.id) + '" data-part="' + esc(label) + '">∑ 公式</button>' +
      '<button class="btn tiny" data-action="part-solve" data-id="' + esc(it.id) + '" data-part="' + esc(label) + '">🤖 批改</button>' +
      '<button class="btn tiny" data-action="part-answer" data-id="' + esc(it.id) + '" data-part="' + esc(label) + '">👀 答案</button>' +
      '</div>';
  }

  function partResultHTML(it, label) {
    var res = (it.partResults || {})[label];
    var imgs = (it.partAnswerImageIds || {})[label] || [];
    var imgHTML = imgs.length
      ? '<div class="thumbs">' + imgs.map(function (id) {
          return '<div class="thumb"><img data-img="' + esc(id) + '" data-action="zoom" alt="作答图片"></div>';
        }).join('') + '</div>'
      : '';
    if (!res) return imgHTML;
    var html = '<div class="part-result">';
    if (res.standardAnswer) html += '<div class="answer-line"><b>参考答案：</b>' + renderMathText(res.standardAnswer) + '</div>';
    if ((res.points || []).length) {
      html += '<div class="ms-view">' + res.points.map(function (p) {
        var hasScore = typeof p.awarded === 'number' && typeof p.max === 'number';
        var ok = hasScore && p.awarded >= p.max;
        return '<div class="ms-view-item' + (ok ? '' : ' missed') + '">' + (ok ? '✓ ' : '✗ ') + renderMathText(p.point) +
          (hasScore ? '（' + p.awarded + '/' + p.max + '）' : '') + (p.comment ? ' —— ' + renderMathText(p.comment) : '') + '</div>';
      }).join('') + '</div>';
    }
    if (res.mode === 'grade' && typeof res.score === 'number') {
      html += '<div class="mine-line"><b>得分：' + res.score + ' / ' + (res.fullMarks || '') + '</b></div>';
    }
    if (res.comment) html += '<div class="mine-line">📝 ' + renderMathText(res.comment) + '</div>';
    return html + '</div>' + (imgHTML ? (res.standardAnswer || (res.points||[]).length ? '<div style="margin-top:6px">' + imgHTML + '</div>' : imgHTML) : '');
  }

  function itemCardHTML(it) {
    var topicChips = (it.topics || []).map(function (id) {
      return '<span class="badge topic" data-action="filter-topic" data-topic="' + esc(id) + '">' + esc(topicName(id)) + '</span>';
    }).join('');
    var causeChips = (it.causes || []).map(function (k) {
      var note = (it.causeNotes || {})[k] || '';
      return '<span class="badge cause"' + (note ? ' title="' + esc(note) + '"' : '') + '>' + esc(causeLabel(k)) + (note ? '：' + esc(note) : '') + '</span>';
    }).join('');
    var missed = (it.markScheme || []).filter(function (m) { return m.missed; }).length;
    var msChip = missed ? '<span class="badge cause">漏 ' + missed + ' 个要点</span>' : '';

    var subCount = (state.submissions || []).filter(function (s) { return s.questionId === it.id; }).length;
    var answeredChip = subCount ? '<span class="badge topic">已作答 ' + subCount + ' 次</span>' : '';

    var ansId = 'ans-' + it.id;
    var msList = (it.markScheme || []).filter(function (m) { return m && m.point; });
    var hasGraded = (state.submissions || []).some(function (s) {
      return s.questionId === it.id && s.status === 'graded' && s.grade;
    });
    var hasAnswer = !!(it.correctAnswer || it.myAnswer || msList.length || hasGraded);
    var canAuto = canAutoGrade();
    var answerHTML =
      '<div class="answer-box hidden" id="' + ansId + '">' +
        '<div class="answer-line"><b>正确答案：</b>' +
          renderMathText(it.correctAnswer || (canAuto ? '（还没有答案，点「查看答案」让 AI 解出来）' : '（还没有答案）')) + '</div>' +
        (it.myAnswer ? '<div class="mine-line">我的答案：' + renderMathText(it.myAnswer) + '</div>' : '') +
        (msList.length ? '<div class="ms-view">' + msList.map(function (m) {
          return '<div class="ms-view-item' + (m.missed ? ' missed' : '') + '">' +
            (m.missed ? '✗ ' : '✓ ') + renderMathText(m.point) + '</div>';
        }).join('') + '</div>' : '') +
      '</div>' +
      '<button class="btn tiny answer-toggle" data-action="reveal-card" data-target="' + ansId + '" data-item="' + esc(it.id) + '">' +
        (hasAnswer ? '👀 查看答案' : (canAuto ? '👀 查看答案（AI 生成）' : '👀 查看答案')) +
      '</button>';

    var diffStars = '★★★'.slice(0, Math.max(1, Math.min(3, it.difficulty || 2)));
    var mastered = statusOf(it.id) === 'mastered';
    var canEdit = !state.cloud || !!(state.me && (it.ownerId === state.me.id || state.me.role === 'admin'));
    var ownerChip = (state.cloud && it.ownerName)
      ? '<span class="badge topic">' + esc(it.ownerName) + '</span>'
      : '';
    // 题干已有文字时，默认收起原图（点「查看原图」再显示）
    var hasText = !!(it.question && it.question.trim());
    var thumbsId = 'thumbs-' + it.id;
    // 有图就始终显示原图（图表是题目的一部分），文字只是补充
    var __longText = String(it.question || '').length > 300;
    var thumbsBlock = (__longText
      ? '<div class="q-actions"><button class="link" data-action="toggle-page-image" data-id="' + esc(it.id) + '">🖼 查看原图</button></div>' +
        '<div class="page-image hidden" id="pimg-' + esc(it.id) + '">' + thumbsHTML(it) + '</div>'
      : thumbsHTML(it)) +
      ((hasText && (it.imageIds || []).length)
        ? '<div class="q-actions">' +
            '<button class="link" data-action="copy-question" data-id="' + esc(it.id) + '">📋 复制题目</button>' +
            '<button class="link danger" data-action="remove-images" data-id="' + esc(it.id) + '">🗑 删除原图</button>' +
          '</div>'
        : '');

    var subs = mySubmissionsFor(it.id);
    var gradedSub = null;
    var pendingSub = null;
    for (var si = 0; si < subs.length; si++) {
      if (subs[si].status === 'graded' && subs[si].grade && !gradedSub) gradedSub = subs[si];
      else if (subs[si].status !== 'graded' && !pendingSub) pendingSub = subs[si];
    }
    var pendingCount = subs.filter(function (s) { return s.status !== 'graded'; }).length;
    var gradeHTML = '';
    if (gradedSub) {
      var g = gradedSub.grade;
      gradeHTML = '<div class="grade-box">' +
        '<div class="grade-head"><span class="grade-score">' + esc(g.score) + ' / ' + esc(g.fullMarks) + '</span>' +
        '<span class="muted">我的作答 · 已批改</span>' +
        (pendingCount ? '<span class="badge st-new">另有 ' + pendingCount + ' 次待批改</span>' : '') +
        '</div>' +
        (g.standardAnswer ? '<div class="mine-line"><b>参考答案：</b>' + renderMathText(g.standardAnswer) + '</div>' : '') +
        ((gradedSub.answerImageIds || []).length ? '<div class="mine-line"><b>我的作答图片：</b></div><div class="thumbs">' +
          gradedSub.answerImageIds.map(function (id) {
            return '<div class="thumb"><img data-img="' + esc(id) + '" data-action="zoom" alt="我的作答图片"></div>';
          }).join('') + '</div>' : '') +
        ((g.points || []).length ? '<div class="ms-view">' + g.points.map(function (p) {
          var hasScore = typeof p.awarded === 'number' && typeof p.max === 'number';
          var ok = hasScore && p.awarded >= p.max;
          return '<div class="ms-view-item' + (ok ? '' : ' missed') + '">' + (ok ? '✓ ' : '✗ ') + renderMathText(p.point) +
            (hasScore ? '（' + p.awarded + '/' + p.max + '）' : '') +
            (p.comment ? ' —— ' + renderMathText(p.comment) : '') + '</div>';
        }).join('') + '</div>' : '') +
        (g.comment ? '<div class="mine-line">📝 ' + renderMathText(g.comment) + '</div>' : '') +
        ((g.causes || []).length ? '<div class="chips">' + g.causes.map(function (c) {
          return '<span class="badge cause">' + esc(causeLabel(c)) + '</span>';
        }).join('') + '</div>' : '') +
        '</div>';
    } else if (pendingCount) {
      gradeHTML = '<div class="grade-pending">⏳ 已提交 ' + pendingCount + ' 次作答，等待批改' +
        (pendingSub
          ? ' <button class="btn tiny primary" data-action="grade-now" data-id="' + esc(pendingSub.id) + '">⚡ 立即批改</button>'
          : '') +
        '</div>';
    }

    var __parts = questionParts(it.question || '');
    var __hasImg = (it.imageIds || []).length > 0;
    var __split = splitStem(it.question || '');
    var __multipart = __parts.length > 0;
    var answerInputsHTML = '<div class="rich-answer inline-answer-text" contenteditable="true" data-ph="在这里写答案 / 解题过程；画图题可上传手写或绘图"></div>';

    function __actionRow() {
      return '<div class="inline-answer-actions part-actions">' +
        '<label class="btn tiny">📷 手写/绘图<input type="file" class="answer-file" accept="image/*" multiple data-id="' + esc(it.id) + '" hidden></label>' +
        '<button class="btn tiny" data-action="open-formula" data-id="' + esc(it.id) + '">∑ 插入公式</button>' +
        '<span class="answer-thumbs" id="athumb-' + esc(it.id) + '"></span>' +
        '<span class="grow"></span>' +
        '<button class="btn tiny primary" data-action="submit-inline-answer" data-id="' + esc(it.id) + '">提交作答</button>' +
      '</div>';
    }

    var questionHTML = '';
    if (__multipart) {
      // 每个小题：小题文字 → 紧跟该小题的答题框
      questionHTML = (__split.stem ? '<div class="q-text">' + renderMathText(__split.stem) + '</div>' : '') +
        thumbsBlock +
        __parts.map(function (p) {
          return '<div class="q-part">' +
            '<div class="q-text q-text-sub">(' + esc(p.label) + ') ' + renderMathText(p.body) + '</div>' +
            '<div class="rich-answer inline-answer-text" contenteditable="true" data-part="' + esc(p.label) + '" data-ph="第 (' + esc(p.label) + ') 小题的答案 / 过程"></div>' +
            partActionsHTML(it, p.label) +
            partResultHTML(it, p.label) +
          '</div>';
        }).join('') +
        __actionRow();
    } else if (it.question) {
      if (__hasImg && __split.rest) {
        questionHTML = '<div class="q-text">' + renderMathText(__split.stem) + '</div>' + thumbsBlock +
          '<div class="q-text q-text-sub">' + renderMathText(__split.rest) + '</div>';
      } else {
        questionHTML = '<div class="q-text">' + renderMathText(it.question) + '</div>' + thumbsBlock;
      }
    } else {
      questionHTML = thumbsBlock;
    }
    var __collapsed = !(state.expanded && state.expanded[it.id]);
    return '<article class="card item-card' + (__collapsed ? ' collapsed' : '') + '" data-id="' + esc(it.id) + '">' +
      '<div class="item-head">' +
        '<span class="badge ' + subjectClass(it.subject) + '">' + esc(it.subject || '其他') + '</span>' +
        '<span class="badge st-' + esc(statusOf(it.id)) + '">' + esc(statusLabel(statusOf(it.id))) + '</span>' +
        '<span class="badge diff">' + diffStars + '</span>' +
        (state.transcribing && state.transcribing[it.id] ? '<span class="badge st-new">🤖 识别文字中…</span>' : '') +
        '<span class="item-source">' + esc(it.source || '') + '</span>' +
        ownerChip +
        '<span class="grow"></span>' +
        '<button class="link" data-action="toggle-card" data-id="' + esc(it.id) + '">' + (__collapsed ? '▸ 展开' : '▾ 收起') + '</button>' +
        (canEdit ? '<button class="link" data-action="toggle-mastered" data-id="' + esc(it.id) + '">' + (mastered ? '取消已掌握' : '标记已掌握') + '</button>' : '') +
        (__multipart ? '' : '<button class="link" data-action="toggle-answer-box" data-id="' + esc(it.id) + '">✍️ 作答</button>') +
        ((canEdit && state.cloud && typeof Cloud !== 'undefined' && Cloud.health && Cloud.health.autoGrade && (it.imageIds || []).length)
          ? '<button class="link" data-action="transcribe-item" data-id="' + esc(it.id) + '">🔤 转文字</button>'
          : '') +
        ((canEdit && state.cloud && typeof Cloud !== 'undefined' && Cloud.health && Cloud.health.autoGrade && (it.imageIds || []).length)
          ? '<button class="link" data-action="crop-figure" data-id="' + esc(it.id) + '">✂ 裁剪图形</button>'
          : '') +
        ((canEdit && state.cloud && typeof Cloud !== 'undefined' && Cloud.health && Cloud.health.autoGrade && ((it.ocrImageIds || []).length || (it.prevImageIds || []).length || (it.imageIds || []).length))
          ? '<button class="link" data-action="recrop-item" data-id="' + esc(it.id) + '">🔄 重裁图形</button>'
          : '') +
        ((canEdit && (it.imageIds || []).length)
          ? '<button class="link" data-action="clean-image" data-id="' + esc(it.id) + '">🪄 去底色</button>'
          : '') +
        ((canEdit && (it.imageIds || []).length)
          ? '<button class="link" data-action="redraw-image" data-id="' + esc(it.id) + '">🎨 AI 重绘</button>'
          : '') +
        ((canEdit && (it.prevImageIds || []).length)
          ? '<button class="link" data-action="restore-image" data-id="' + esc(it.id) + '">↩ 还原原图</button>'
          : '') +
        ((canEdit && state.cloud && typeof Cloud !== 'undefined' && Cloud.health && Cloud.health.autoGrade)
          ? '<button class="link" data-action="tag-item" data-id="' + esc(it.id) + '">🏷 识别知识点</button>'
          : '') +
        (canEdit ? '<button class="link" data-action="edit-item" data-id="' + esc(it.id) + '">编辑</button>' : '') +
        (canEdit ? '<button class="link danger" data-action="delete-item" data-id="' + esc(it.id) + '">删除</button>' : '') +
      '</div>' +
      '<div class="card-preview">' + esc(String(it.question || '（只有图片）').replace(/\s+/g, ' ').slice(0, 110)) + '</div>' +
      '<div class="card-body">' +
      questionHTML +
      ((it.imageIds || []).length && (it.question || '').replace(/\s/g, '').length < 40
        ? '<div class="q-warn">⚠️ 文字可能没识别完整：点「🔤 转文字」重试，或点「编辑」手动补充</div>'
        : '') +
      ((topicChips || causeChips || msChip || answeredChip) ? '<div class="chips">' + topicChips + causeChips + msChip + answeredChip + '</div>' : '') +
      answerHTML +
      gradeHTML +
      (__multipart ? '' :
      '<div class="inline-answer hidden" id="ansbox-' + esc(it.id) + '">' +
        answerInputsHTML +
        '<div class="inline-answer-actions">' +
          '<label class="btn tiny">📷 手写/绘图<input type="file" class="answer-file" accept="image/*" multiple data-id="' + esc(it.id) + '" hidden></label>' +
          '<button class="btn tiny" data-action="open-formula" data-id="' + esc(it.id) + '">∑ 插入公式</button>' +
          '<span class="answer-thumbs" id="athumb-' + esc(it.id) + '"></span>' +
          '<span class="grow"></span>' +
          '<button class="btn tiny" data-action="cancel-inline-answer" data-id="' + esc(it.id) + '">取消</button>' +
          '<button class="btn tiny primary" data-action="submit-inline-answer" data-id="' + esc(it.id) + '">提交作答</button>' +
        '</div>' +
      '</div>') +
      (it.note ? '<div class="mine-line">📝 ' + esc(it.note) + '</div>' : '') +
      '</div>' +
    '</article>';
  }

  function groupedHTML(list) {
    var groups = {};
    var order = [];
    list.forEach(function (it) {
      var ids = (it.topics || []).filter(Boolean);
      if (!ids.length) ids = ['__none__'];
      ids.forEach(function (tid) {
        if (!groups[tid]) { groups[tid] = []; order.push(tid); }
        groups[tid].push(it);
      });
    });
    order.sort(function (a, b) { return groups[b].length - groups[a].length; });
    return order.map(function (tid) {
      var name = tid === '__none__' ? '未分类' : topicName(tid);
      var t = tid === '__none__' ? null : topicById(tid);
      var subj = t ? t.subject : '';
      return '<section class="topic-group">' +
        '<div class="topic-group-head">' +
          '<span class="badge ' + (subj ? subjectClass(subj) : 's-other') + '">' + esc(subj || '未分类') + '</span>' +
          '<h3>' + esc(name) + '</h3>' +
          '<span class="muted">' + groups[tid].length + ' 题</span>' +
          '<span class="grow"></span>' +
          (tid !== '__none__' ? '<button class="link" data-action="filter-topic" data-topic="' + esc(tid) + '">只看这个</button>' : '') +
        '</div>' +
        '<div class="group-list">' + groups[tid].map(itemCardHTML).join('') + '</div>' +
      '</section>';
    }).join('');
  }

  function renderItems() {
    var list = filterItems();
    $('#items-count').textContent = '共 ' + state.items.length + ' 题，当前显示 ' + list.length + ' 题' +
      (state.cloud ? ' · 全班共享：别人新传的题点右上角「刷新」' : '');
    var gt = $('#group-toggle');
    if (gt) gt.textContent = state.groupMode ? '📋 平铺列表' : '🗂 按知识点';
    var box = $('#item-list');
    box.classList.toggle('grouped', !!state.groupMode);
    if (!state.items.length) {
      box.innerHTML = '<div class="empty"><h3>还没有错题</h3>' +
        '<p>点右上角「+ 新增错题」录入第一题，或去「设置 → 载入示例数据」看看效果。</p>' +
        '<p><button class="btn primary" data-action="new-item">+ 新增错题</button></p></div>';
      return;
    }
    if (!list.length) {
      var f = state.filters || {};
      var active = [];
      if (f.q) active.push('搜索"<b>' + esc(f.q) + '</b>"');
      if (f.subject) active.push('科目 ' + esc(f.subject));
      if (f.status) active.push('状态');
      box.innerHTML = '<div class="empty"><h3>没有符合条件的错题</h3>' +
        '<p>' + (active.length ? '当前筛选：' + active.join('、') : '试试换关键词') + '</p>' +
        '<p><button class="btn primary" data-action="clear-filters">清空筛选条件，显示全部 ' + state.items.length + ' 题</button></p></div>';
      return;
    }
    box.innerHTML = state.groupMode ? groupedHTML(list) : list.map(itemCardHTML).join('');
    hydrateImages(box);
    refreshAllAnswerPreviews();
  }

  function toggleMastered(id) {
    var cur = statusOf(id);
    saveProgress(id, { status: cur === 'mastered' ? 'reviewing' : 'mastered' }).then(function () {
      renderCurrent();
      refreshReviewCounts();
    });
  }

  function deleteItem(id) {
    var it = byId(state.items, 'id', id);
    if (!it) return;
    if (!confirm('删除这道错题？')) return;
    var ids = it.imageIds || [];
    state.items = state.items.filter(function (x) { return x.id !== id; });
    Promise.all([DataStore.del('items', id)].concat(ids.map(function (iid) {
      revokeImage(iid);
      return DataStore.del('images', iid);
    }))).then(function () {
      renderCurrent();
      refreshReviewCounts();
      toast('已删除', 'ok');
    });
  }

  // ======================= 编辑器 =======================
  function defaultItem() {
    return {
      id: null,
      subject: '数学 AA',
      source: '',
      date: todayISO(),
      topics: [],
      causes: [],
      difficulty: 2,
      status: 'new',
      question: '',
      myAnswer: '',
      correctAnswer: '',
      markScheme: [],
      note: '',
      imageIds: [],
      review: { due: todayISO(), interval: 0, ease: 2.5, reps: 0 }
    };
  }

  function showModal(id) { $('#' + id).classList.remove('hidden'); document.body.style.overflow = 'hidden'; }
  function closeModal(id) { var el = $('#' + id); if (el) el.classList.add('hidden'); document.body.style.overflow = ''; }
  function hideModal(id) { $('#' + id).classList.add('hidden'); document.body.style.overflow = ''; }

  function openEditor(id) {
    var base = id ? clone(byId(state.items, 'id', id)) : defaultItem();
    if (!base) return;
    state.editing = { id: id || null, item: base, images: [], removed: [] };

    var promises = (base.imageIds || []).map(function (iid) {
      return getImageUrl(iid).then(function (url) { return { id: iid, url: url || '' }; });
    });
    $('#editor-title').textContent = id ? '编辑错题' : '新增错题';
    var __me = $('#modal-editor'); if (__me) __me.classList.toggle('simple-upload', !id);
    Promise.all(promises).then(function (arr) {
      state.editing.images = arr;
      fillEditor();
      showModal('modal-editor');
    });
  }

  function fillEditor() {
    var it = state.editing.item;
    // 兼容旧数据里的旧科目名（如 "数学"）
    var subjSel = $('#e-subject');
    if (it.subject) {
      var exists = false;
      for (var oi = 0; oi < subjSel.options.length; oi++) {
        if (subjSel.options[oi].value === it.subject) { exists = true; break; }
      }
      if (!exists) {
        var opt = document.createElement('option');
        opt.value = it.subject;
        opt.textContent = it.subject;
        subjSel.appendChild(opt);
      }
      subjSel.value = it.subject;
    } else {
      subjSel.value = '数学 AA';
    }
    $('#e-date').value = it.date || todayISO();
    $('#e-status').value = it.id ? statusOf(it.id) : 'new';
    $('#e-diff').value = String(it.difficulty || 2);
    $('#e-source').value = it.source || '';
    var __pn = $('#e-pick-nums');
    if (__pn) __pn.value = it.pickNums || '';
    $('#e-topics').value = (it.topics || []).map(topicName).join(', ');
    $('#e-question').value = it.question || '';
    $('#e-my').value = it.myAnswer || '';
    $('#e-correct').value = it.correctAnswer || '';
    $('#e-note').value = it.note || '';

    $('#e-causes').innerHTML = CAUSES.map(function (c) {
      var on = (it.causes || []).indexOf(c.k) >= 0;
      return '<button type="button" class="chip' + (on ? ' on' : '') + '" data-action="toggle-cause" data-cause="' + c.k + '">' + esc(c.label) + '</button>';
    }).join('');

    var ms = it.markScheme || [];
    $('#e-ms').innerHTML = ms.length
      ? ms.map(function (m) { return msRowHTML(m.point, m.missed); }).join('')
      : msRowHTML('', false);

    // 云端模式默认收起答案区（答案由 AI 批改生成）；离线模式默认展开
    var block = $('#e-answer-block');
    var toggle = $('#e-answer-toggle');
    var hasAnswer = !!(it.correctAnswer || it.myAnswer || ms.length);
    if (block) block.classList.toggle('hidden', state.cloud && !hasAnswer);
    if (toggle) toggle.textContent = (block && !block.classList.contains('hidden'))
      ? '▾ 收起答案区'
      : '▸ 已有答案？展开填写（可留空）';
    renderEditorImages();
  }

  function msRowHTML(point, missed) {
    return '<div class="ms-row">' +
      '<input type="text" class="ms-text" placeholder="一个得分点 / 关键词" value="' + esc(point || '') + '">' +
      '<label class="missed"><input type="checkbox" class="ms-missed"' + (missed ? ' checked' : '') + '> 漏了</label>' +
      '<button type="button" class="icon-btn" data-action="del-ms">✕</button>' +
    '</div>';
  }

  function renderEditorImages() {
    var box = $('#e-images');
    box.innerHTML = state.editing.images.map(function (im, i) {
      return '<div class="image-cell"><img src="' + esc(im.url) + '" alt="">' +
        '<button type="button" class="rm" data-action="rm-image" data-idx="' + i + '">✕</button></div>';
    }).join('');
  }

  function addImageFiles(fileList) {
    var files = Array.prototype.slice.call(fileList).filter(function (f) {
      return f && /^image\//.test(f.type || '');
    });
    if (!files.length) return;
    Promise.all(files.map(compressImage)).then(function (blobs) {
      blobs.forEach(function (blob) {
        state.editing.images.push({ id: null, blob: blob, url: URL.createObjectURL(blob) });
      });
      renderEditorImages();
    });
  }

  function removeEditorImage(idx) {
    var im = state.editing.images[idx];
    if (!im) return;
    if (im.id) state.editing.removed.push(im.id);
    if (im.url && im.url.indexOf('blob:') === 0) URL.revokeObjectURL(im.url);
    state.editing.images.splice(idx, 1);
    renderEditorImages();
  }

  function ensureTopic(name, subject) {
    name = String(name || '').trim();
    if (!name) return null;
    var found = state.topics.filter(function (t) { return t.name === name && t.subject === subject; })[0];
    if (found) return found.id;
    var t = { id: uid(), subject: subject, name: name, definition: '', formula: '', pitfalls: '' };
    state.topics.push(t);
    DataStore.put('topics', t).catch(function () {});
    return t.id;
  }

  function pdfPageItemsToText(items) {
    var its = [];
    (items || []).forEach(function (it) {
      if (!it.str || !String(it.str).trim()) return;
      var tr = it.transform || [1, 0, 0, 1, 0, 0];
      var sz = Math.abs(tr[3]) || it.height || 10;
      its.push({ str: it.str, x: tr[4], y: tr[5], size: sz, w: it.width || 0 });
    });
    its.sort(function (a, b) { if (Math.abs(a.y - b.y) > 1) return b.y - a.y; return a.x - b.x; });
    var lines = [];
    its.forEach(function (t) {
      var l = lines[lines.length - 1];
      if (l && Math.abs(t.y - l.y) <= Math.max(t.size, l.size) * 0.8) {
        l.parts.push(t);
        if (t.size > l.size) { l.y = t.y; l.size = t.size; }
      } else {
        lines.push({ y: t.y, size: t.size, parts: [t] });
      }
    });
    return lines.map(function (l) {
      l.parts.sort(function (a, b) { return a.x - b.x; });
      var out = '', prev = null;
      l.parts.forEach(function (t) {
        if (prev) {
          var gap = t.x - (prev.x + prev.w);
          if (gap > Math.max(2, l.size * 0.22)) out += ' ';
        }
        out += t.str;
        prev = t;
      });
      return out.trim();
    }).join('\n');
  }

  function docFileToText(file) {
    return new Promise(function (resolve, reject) {
      var name = String(file.name || '').toLowerCase();
      if (/\.docx$/.test(name)) {
        if (!window.mammoth) { reject(new Error('mammoth 未加载')); return; }
        var fr = new FileReader();
        fr.onload = function () {
          window.mammoth.extractRawText({ arrayBuffer: fr.result }).then(function (r) { resolve({ text: String(r.value || '').trim(), pages: [], pageTexts: [] }); }).catch(reject);
        };
        fr.onerror = function () { reject(new Error('读取文件失败')); };
        fr.readAsArrayBuffer(file);
        return;
      }
      if (/\.pdf$/.test(name)) {
        if (!window.pdfjsLib) { reject(new Error('pdf.js 未加载')); return; }
        try { window.pdfjsLib.GlobalWorkerOptions.workerSrc = 'js/pdf.worker.min.js'; } catch (e) {}
        var fr2 = new FileReader();
        fr2.onload = function () {
          window.pdfjsLib.getDocument({ data: fr2.result }).promise.then(function (pdf) {
            var texts = [], pages = [];
            var p = Promise.resolve();
            for (var i = 1; i <= pdf.numPages; i++) {
              (function (pageNo) {
                p = p.then(function () { return pdf.getPage(pageNo); }).then(function (page) {
                  return page.getTextContent().then(function (tc) { texts.push(pdfPageItemsToText(tc.items)); return page; });
                }).then(function (page) {
                  return new Promise(function (res2) {
                    try {
                      var viewport = page.getViewport({ scale: 1.35 });
                      var canvas = document.createElement('canvas');
                      canvas.width = Math.max(1, Math.round(viewport.width));
                      canvas.height = Math.max(1, Math.round(viewport.height));
                      var ctx = canvas.getContext('2d');
                      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
                      page.render({ canvasContext: ctx, viewport: viewport }).promise.then(function () {
                        canvas.toBlob(function (blob) { pages.push(blob || null); res2(); }, 'image/jpeg', 0.85);
                      }).catch(function () { pages.push(null); res2(); });
                    } catch (e) { pages.push(null); res2(); }
                  });
                });
              })(i);
            }
            return p.then(function () { resolve({ text: texts.join('\n').trim(), pages: pages, pageTexts: texts }); });
          }).catch(reject);
        };
        fr2.onerror = function () { reject(new Error('读取文件失败')); };
        fr2.readAsArrayBuffer(file);
        return;
      }
      reject(new Error('多题只支持 .docx 或 .pdf 文件'));
    });
  }

  function splitDocQuestions(text) {
    var t = String(text || '').replace(/\r/g, '').replace(/\u00a0/g, ' ').trim();
    if (!t) return [];
    var lines = t.split('\n');
    var marks = [];
    for (var i = 0; i < lines.length; i++) {
      var ln = lines[i];
      var m = ln.match(/^\s*[（(]?(\d{1,3})\s*[.、．)）]\s*(?=\S|$)/);
      if (!m) m = ln.match(/^\s*(?:question|exercise)\s*(\d{1,3})\b/i);
      if (!m) m = ln.match(/^\s*(?:第\s*(\d{1,3})\s*题|问题\s*(\d{1,3}))/);
      if (m) marks.push(i);
    }
    if (marks.length >= 2) {
      return marks.map(function (start, k) {
        var end = (k + 1 < marks.length) ? marks[k + 1] : lines.length;
        return lines.slice(start, end).join('\n').trim();
      }).filter(Boolean);
    }
    // 没有题号 → 按空行分段
    var blocks = t.split(/\n\s*\n+/).map(function (s2) { return s2.trim(); }).filter(function (s2) { return s2.length >= 20; });
    if (blocks.length >= 2) return blocks;
    return [t];
  }

  function attachDocPageImages(created, pageBlobs, qpages) {
    var pageIds = {};
    var chain = Promise.resolve();
    created.forEach(function (it, i) {
      var pi = qpages[i];
      if (pi < 0 || !pageBlobs[pi]) return;
      chain = chain.then(function () {
        if (!pageIds[pi]) {
          var pid = uid();
          return DataStore.put('images', { id: pid, blob: pageBlobs[pi], type: 'image/jpeg', name: '' }).then(function () { pageIds[pi] = pid; });
        }
      }).then(function () {
        return Cloud.detectFigure(it.id, pageIds[pi], it.question || '').then(function (res2) {
          if (res2 && res2.found && res2.box && res2.box.w >= 0.02 && res2.box.h >= 0.02) {
            return cropImageId(pageIds[pi], res2.box).then(function (nid) {
              if (!nid) return null;
              it.imageIds = [nid];
              it.prevImageIds = [pageIds[pi]];
              it.updatedAt = new Date().toISOString();
              return DataStore.put('items', it);
            });
          }
          return null;
        }).catch(function () { return null; });
      });
    });
    return chain;
  }

  function handleDocUpload(file) {
    toast('正在读取文档…', 'ok');
    docFileToText(file).then(function (res) {
      var text = (res && res.text) || '';
      var pageBlobs = (res && res.pages) || [];
      var pageTexts = (res && res.pageTexts) || [];
      if (!text || text.length < 20) throw new Error('文档里没读到文字（扫描版 PDF 请用图片上传）');
      var qs = splitDocQuestions(text);
      if (!qs.length) throw new Error('没识别到题目');
      if (!confirm('从文档识别到 ' + qs.length + ' 道题，全部导入？')) return;
      var norm = function (x) { return String(x).replace(/\s+/g, ' ').trim(); };
      var normPages = pageTexts.map(norm);
      var qpages = qs.map(function (q) {
        var probe = norm(q).slice(0, 60);
        for (var k = 0; k < normPages.length; k++) if (normPages[k].indexOf(probe) >= 0) return k;
        return -1;
      });
      var base = defaultItem();
      var created = [];
      var seq = Promise.resolve();
      qs.forEach(function (qtext) {
        var it = Object.assign({}, base, { id: uid(), question: qtext, subject: guessSubject(qtext) || '其他', imageIds: [], topics: [], causes: [], markScheme: [], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
        created.push(it);
        seq = seq.then(function () { return DataStore.put('items', it); });
      });
      return seq.then(function () { return bootData(); }).then(function () {
        hideModal('modal-editor');
        state.editing = null;
        renderCurrent();
        toast('已导入 ' + created.length + ' 道题，正在识别图形…', 'ok');
        if (!pageBlobs.length) return null;
        return attachDocPageImages(created, pageBlobs, qpages).then(function () { return bootData(); }).catch(function () { return null; }).then(function () { renderCurrent(); });
      }).then(function () {
        setTimeout(function () { autoClassifyQueue(created.map(function (it) { return it.id; })); }, 500);
      });
    }).catch(function (e) { toast('文档导入失败：' + (e && e.message ? e.message : e), 'err'); });
  }

  function saveItem() {
    var ed = state.editing;
    if (!ed) return;
    var question = $('#e-question').value.trim();
    var subject = $('#e-subject').value || '化学';
    if (!question && !ed.images.length) {
      toast('至少写个题干，或者加一张题目图片', 'err');
      return;
    }

    var names = $('#e-topics').value.split(/[,，、]/).map(function (s) { return s.trim(); }).filter(Boolean);
    var topicIds = [];
    names.forEach(function (n) {
      var tid = ensureTopic(n, subject);
      if (tid && topicIds.indexOf(tid) < 0) topicIds.push(tid);
    });

    var it = ed.item;
    if (!it.id) it.id = uid();
    it.subject = subject;
    it.date = $('#e-date').value || todayISO();
    it.status = $('#e-status').value || 'new';
    it.difficulty = parseInt($('#e-diff').value, 10) || 2;
    it.source = $('#e-source').value.trim();
    var __pick = $('#e-pick-nums');
    it.pickNums = __pick ? __pick.value.trim() : '';
    it.topics = topicIds;
    it.question = question;
    it.myAnswer = $('#e-my').value.trim();
    it.correctAnswer = $('#e-correct').value.trim();
    it.note = $('#e-note').value.trim();
    it.causes = $$('.chip.on', $('#e-causes')).map(function (c) { return c.getAttribute('data-cause'); });
    it.markScheme = $$('.ms-row', $('#e-ms')).map(function (row) {
      return {
        point: $('.ms-text', row).value.trim(),
        missed: $('.ms-missed', row).checked
      };
    }).filter(function (m) { return m.point; });

    ed.images.forEach(function (im) { if (!im.id) { im.id = uid(); im.isNew = true; } });
    var __hadNewImg = ed.images.some(function (im) { return im.isNew; });
    var __removedImg = (ed.removed || []).length > 0;
    it.imageIds = ed.images.map(function (im) { return im.id; });
    if (__hadNewImg || __removedImg || !(it.ocrImageIds || []).length) {
      it.ocrImageIds = it.imageIds.slice();   // OCR 专用：始终保存这次上传的原始清晰图
    }
    it.updatedAt = new Date().toISOString();
    if (!it.createdAt) it.createdAt = it.updatedAt;
    if (!it.review) it.review = { due: todayISO(), interval: 0, ease: 2.5, reps: 0 };

    var writes = ed.images.filter(function (im) { return im.isNew; }).map(function (im) {
      return DataStore.put('images', {
        id: im.id,
        blob: im.blob,
        type: (im.blob && im.blob.type) || 'image/jpeg',
        name: ''
      });
    });
    var dels = ed.removed.map(function (id) {
      revokeImage(id);
      return DataStore.del('images', id);
    });

    // ===== 立刻上屏：先关弹窗、卡片先显示（图片用本地预览），上传在后台继续 =====
    ed.images.forEach(function (im) {
      if (im.blob && !state.imageUrls[im.id]) {
        try { state.imageUrls[im.id] = URL.createObjectURL(im.blob); } catch (e) {}
      }
    });
    state.items = state.items.filter(function (x) { return x.id !== it.id; });
    state.items.push(it);
    hideModal('modal-editor');
    state.editing = null;
    state.filters = { subject: '', topic: '', cause: '', status: '', q: '' };
    ['#f-subject', '#f-topic', '#f-cause', '#f-status', '#f-search'].forEach(function (sel) {
      var el = $(sel);
      if (el) el.value = '';
    });
    rebuildFilters();
    renderCurrent();
    refreshReviewCounts();
    toast('已保存，正在上传图片…', 'ok');

    // 串行写入：图片一张一张上传，避免并发写库互相覆盖（第二页丢失的根因）
    var seq = Promise.resolve();
    writes.concat(dels).forEach(function (task) {
      seq = seq.then(function () { return task; });
    });
    seq.then(function () {
      return DataStore.put('items', it);
    }).then(function (saved) {
      if (saved && saved.id) {
        it = Object.assign({}, it, saved); // 云端会补 ownerId / ownerName
        state.items = state.items.filter(function (x) { return x.id !== it.id; });
        state.items.push(it);
        renderCurrent();
      }
      var __st = it.status || 'new';
      if (__st === 'new' && !statusOf(it.id)) return null; // 默认状态不重复写库
      return saveProgress(it.id, { status: __st });
    }).then(function () {
      autoOutlineTag(it.id);
      toast('保存完成', 'ok');
      // 手动录入（无图片）→ 自动让 AI 分类科目/知识点/错因
      if (state.cloud && typeof Cloud !== 'undefined' && !(it.imageIds || []).length) {
        setTimeout(function () {
          Cloud.tag(it.id).then(function () { return bootData(); }).then(function () { renderCurrent(); }).catch(function () {});
        }, 600);
      }
      // 新上传且带图片、题干为空 → 自动转文字（转完自动裁剪图形）
      if ((it.imageIds || []).length && !(it.question || '').trim() && state.cloud &&
          typeof Cloud !== 'undefined' && Cloud.health && Cloud.health.autoGrade) {
        setTimeout(function () {
          if (byId(state.items, 'id', it.id)) transcribeItem(it.id);
        }, 300);
      }
    }).catch(function (e) {
      console.error(e);
      toast('保存失败：' + (e && e.message ? e.message : e), 'err');
    });
  }

  // ======================= 知识点 =======================
  function renderTopics() {
    var q = ($('#topic-search').value || '').trim().toLowerCase();
    var box = $('#topic-list');
    var list = state.topics.filter(function (t) {
      if (!q) return true;
      return (t.name + ' ' + (t.definition || '') + ' ' + (t.formula || '') + ' ' + (t.pitfalls || '')).toLowerCase().indexOf(q) >= 0;
    });
    if (!list.length) {
      box.innerHTML = '<div class="empty"><h3>还没有知识点</h3><p>新增知识点，并给错题打上标签，两边会自动关联。</p></div>';
      return;
    }
    box.innerHTML = list.map(function (t) {
      var count = state.items.filter(function (it) { return (it.topics || []).indexOf(t.id) >= 0; }).length;
      return '<article class="card topic-card">' +
        '<div class="topic-card-head"><h3><span class="badge ' + subjectClass(t.subject) + '">' + esc(t.subject) + '</span>' + esc(t.name) + '</h3></div>' +
        (t.definition ? '<div class="topic-block"><span class="label">定义</span><span class="value">' + esc(t.definition) + '</span></div>' : '') +
        (t.formula ? '<div class="topic-block"><span class="label">公式 / 关键规则</span><span class="value">' + esc(t.formula) + '</span></div>' : '') +
        (t.pitfalls ? '<div class="topic-block"><span class="label">易错点</span><span class="value">' + esc(t.pitfalls) + '</span></div>' : '') +
        '<div class="topic-actions">' +
          '<span class="topic-count" data-action="filter-topic" data-topic="' + esc(t.id) + '">相关错题 ' + count + ' 道 →</span>' +
          '<span class="grow"></span>' +
          '<button class="link" data-action="edit-topic" data-id="' + esc(t.id) + '">编辑</button>' +
          '<button class="link danger" data-action="delete-topic" data-id="' + esc(t.id) + '">删除</button>' +
        '</div>' +
      '</article>';
    }).join('');
  }

  function openTopicEditor(id) {
    var t = id ? clone(byId(state.topics, 'id', id)) : null;
    state.editingTopic = t || { id: null, subject: '化学', name: '', definition: '', formula: '', pitfalls: '' };
    $('#topic-title').textContent = id ? '编辑知识点' : '新增知识点';
    $('#t-name').value = state.editingTopic.name || '';
    $('#t-subject').value = state.editingTopic.subject || '化学';
    $('#t-def').value = state.editingTopic.definition || '';
    $('#t-formula').value = state.editingTopic.formula || '';
    $('#t-pitfalls').value = state.editingTopic.pitfalls || '';
    showModal('modal-topic');
  }

  function saveTopic() {
    var t = state.editingTopic;
    if (!t) return;
    var name = $('#t-name').value.trim();
    if (!name) { toast('知识点名称不能为空', 'err'); return; }
    t.name = name;
    t.subject = $('#t-subject').value || '化学';
    t.definition = $('#t-def').value.trim();
    t.formula = $('#t-formula').value.trim();
    t.pitfalls = $('#t-pitfalls').value.trim();
    if (!t.id) t.id = uid();
    state.topics = state.topics.filter(function (x) { return x.id !== t.id; }).concat([t]);
    DataStore.put('topics', t).then(function () {
      hideModal('modal-topic');
      state.editingTopic = null;
      rebuildFilters();
      renderCurrent();
      toast('知识点已保存', 'ok');
    }).catch(function (e) { toast('保存失败：' + e.message, 'err'); });
  }

  function deleteTopic(id) {
    var t = byId(state.topics, 'id', id);
    if (!t) return;
    var count = state.items.filter(function (it) { return (it.topics || []).indexOf(id) >= 0; }).length;
    if (!confirm('删除知识点「' + t.name + '」？' + (count ? '\n注意：有 ' + count + ' 道错题用了这个标签，标签会被移除（错题本身保留）。' : ''))) return;
    state.topics = state.topics.filter(function (x) { return x.id !== id; });
    state.items.forEach(function (it) {
      if ((it.topics || []).indexOf(id) >= 0) {
        it.topics = it.topics.filter(function (x) { return x !== id; });
        DataStore.put('items', it);
      }
    });
    DataStore.del('topics', id).then(function () {
      rebuildFilters();
      renderCurrent();
      toast('已删除知识点', 'ok');
    });
  }

  // ======================= Mark Scheme =======================
  function renderScheme() {
    var subject = $('#s-subject').value || '';
    var onlyMissed = $('#s-missed').checked;
    var list = state.items.filter(function (it) {
      if (!(it.markScheme || []).length) return false;
      if (subject && it.subject !== subject) return false;
      if (onlyMissed && !it.markScheme.some(function (m) { return m.missed; })) return false;
      return true;
    }).sort(function (a, b) { return String(b.updatedAt).localeCompare(String(a.updatedAt)); });

    var box = $('#scheme-list');
    if (!list.length) {
      box.innerHTML = '<div class="empty"><h3>还没有 Mark Scheme 要点</h3><p>在编辑错题时，把评分要点逐条写进去，并勾上「漏了」。</p></div>';
      return;
    }
    box.innerHTML = list.map(function (it) {
      var points = (it.markScheme || []).filter(function (m) { return !onlyMissed || m.missed; });
      return '<article class="card scheme-card">' +
        '<div class="scheme-head">' +
          '<span class="badge ' + subjectClass(it.subject) + '">' + esc(it.subject) + '</span>' +
          '<span class="item-source">' + esc(it.source || '') + '</span>' +
          '<span class="grow"></span>' +
          '<button class="link" data-action="edit-item" data-id="' + esc(it.id) + '">编辑</button>' +
        '</div>' +
        (it.question ? '<div class="q-text">' + renderMathText(it.question) + '</div>' : '') +
        '<div class="scheme-items" style="margin-top:8px">' + points.map(function (m) {
          return '<div class="scheme-item' + (m.missed ? ' missed' : '') + '">' +
            '<span class="flag">' + (m.missed ? '✗' : '✓') + '</span><span>' + renderMathText(m.point) + '</span></div>';
        }).join('') + '</div>' +
      '</article>';
    }).join('');
  }

  // ======================= 复习 =======================
  function dueList() {
    var today = todayISO();
    return state.items.filter(function (it) {
      if (statusOf(it.id) === 'mastered') return false;
      var d = reviewOf(it.id).due;
      return !d || d <= today;
    }).sort(function (a, b) {
      var da = reviewOf(a.id).due || '0000-00-00';
      var db = reviewOf(b.id).due || '0000-00-00';
      return da.localeCompare(db);
    });
  }

  function refreshReviewCounts() {
    var due = dueList().length;
    var unmastered = state.items.filter(function (it) { return statusOf(it.id) !== 'mastered'; }).length;
    var a = $('#review-due');
    var b = $('#review-total');
    if (a) a.textContent = due;
    if (b) b.textContent = unmastered;
  }

  function startReview() {
    var q = dueList();
    if (!q.length) q = state.items.filter(function (it) { return statusOf(it.id) !== 'mastered'; });
    if (!q.length) { toast('还没有错题，先去「错题本」新增吧', 'err'); return; }
    state.review = { queue: q, idx: 0, revealed: false, done: 0, again: 0 };
    renderReviewStage();
  }

  function renderReviewStage() {
    var stage = $('#review-stage');
    var r = state.review;
    if (!r.queue.length) {
      stage.innerHTML = '<div class="review-empty">🎉 今天没有到期的错题。<br>点上方「开始复习」会从全部未掌握错题里随机安排一轮。</div>';
      return;
    }
    if (r.idx >= r.queue.length) {
      stage.innerHTML = '<div class="review-empty">✅ 本轮完成！<br>记住了 ' + r.done + ' 题，忘了 ' + r.again + ' 题。' +
        '<br><br><button class="btn primary" data-action="start-review">再来一轮</button></div>';
      return;
    }
    var it = r.queue[r.idx];
    var html = '<div class="review-card">' +
      '<div class="review-progress">第 ' + (r.idx + 1) + ' / ' + r.queue.length + ' 题 · ' + esc(it.subject) + ' · ' + esc(it.source || '') + '</div>' +
      '<div class="review-question">' + renderMathText(it.question || '（只有图片，请看下方）') + '</div>' +
      thumbsHTML(it);

    if (!r.revealed) {
      html += '<div class="review-actions"><button class="btn primary" data-action="reveal">显示答案</button></div>';
    } else {
      html += '<div class="review-block"><h4>我的答案</h4>' + renderMathText(it.myAnswer || '（未填写）') + '</div>' +
        '<div class="review-block good"><h4>正确答案</h4>' + renderMathText(it.correctAnswer || '（未填写）') + '</div>';
      if ((it.markScheme || []).length) {
        html += '<div class="review-block"><h4>Mark Scheme 得分点</h4>' + (it.markScheme || []).map(function (m) {
          return (m.missed ? '✗ ' : '✓ ') + renderMathText(m.point);
        }).join('\n') + '</div>';
      }
      if (it.note) html += '<div class="review-block bad"><h4>当时的笔记</h4>' + esc(it.note) + '</div>';
      html += '<div class="review-actions">' +
        '<button class="btn" data-action="rate" data-rate="again">😵 忘了（明天再来）</button>' +
        '<button class="btn" data-action="rate" data-rate="hard">😐 有点难</button>' +
        '<button class="btn primary" data-action="rate" data-rate="good">😎 记住了</button>' +
        '</div>';
    }
    html += '</div>';
    stage.innerHTML = html;
    hydrateImages(stage);
  }

  function applyReview(item, rating) {
    var itemId = item.id;
    var rev = reviewOf(itemId);
    rev = { interval: rev.interval || 0, ease: rev.ease || 2.5, reps: rev.reps || 0, due: rev.due || '' };
    var status = statusOf(itemId);
    if (rating === 'again') {
      rev.interval = 1;
      rev.ease = Math.max(1.3, (rev.ease || 2.5) - 0.2);
      rev.reps = 0;
      status = 'new';
    } else if (rating === 'hard') {
      rev.interval = Math.max(1, Math.round((rev.interval || 1) * 1.5));
      rev.reps = (rev.reps || 0) + 1;
      if (status === 'new') status = 'reviewing';
    } else {
      rev.interval = (rev.reps || 0) === 0 ? 1 : Math.min(60, Math.round((rev.interval || 1) * (rev.ease || 2.5)));
      rev.reps = (rev.reps || 0) + 1;
      status = rev.reps >= 3 ? 'mastered' : 'reviewing';
    }
    rev.due = addDays(todayISO(), rev.interval);
    saveProgress(itemId, { status: status, review: rev });
  }

  function rate(rating) {
    var r = state.review;
    var it = r.queue[r.idx];
    if (!it) return;
    applyReview(it, rating);
    if (rating === 'again') r.again++; else r.done++;
    r.idx++;
    r.revealed = false;
    renderReviewStage();
    refreshReviewCounts();
  }

  // ======================= 统计 =======================
  function barRow(label, num, max, cls) {
    var pct = max > 0 ? Math.round(num / max * 100) : 0;
    return '<div class="bar-row"><span>' + esc(label) + '</span>' +
      '<span class="bar-track"><span class="bar-fill ' + (cls || '') + '" style="width:' + pct + '%"></span></span>' +
      '<span class="bar-num">' + num + '</span></div>';
  }

  function renderStats() {
    var box = $('#stats');
    var total = state.items.length;
    var byStatus = { new: 0, reviewing: 0, mastered: 0 };
    var bySubject = {};
    var byCause = { K: 0, M: 0, C: 0, E: 0 };
    var byTopic = {};
    var missedCount = 0;
    var schemeCount = 0;

    state.items.forEach(function (it) {
      var st = statusOf(it.id);
      byStatus[st] = (byStatus[st] || 0) + 1;
      bySubject[it.subject] = (bySubject[it.subject] || 0) + 1;
      (it.causes || []).forEach(function (c) { byCause[c] = (byCause[c] || 0) + 1; });
      (it.topics || []).forEach(function (t) { byTopic[t] = (byTopic[t] || 0) + 1; });
      (it.markScheme || []).forEach(function (m) { schemeCount++; if (m.missed) missedCount++; });
    });

    var topicArr = Object.keys(byTopic).map(function (id) {
      return { name: topicName(id), num: byTopic[id] };
    }).sort(function (a, b) { return b.num - a.num; }).slice(0, 10);

    var subjectMax = Math.max.apply(null, Object.keys(bySubject).map(function (k) { return bySubject[k]; }).concat([1]));
    var causeMax = Math.max.apply(null, Object.values(byCause).concat([1]));
    var topicMax = Math.max.apply(null, topicArr.map(function (t) { return t.num; }).concat([1]));

    var html = '<div class="stats-grid">' +
      '<div class="card stat-card"><div class="stat-num">' + total + '</div><div class="stat-label">错题总数</div></div>' +
      '<div class="card stat-card"><div class="stat-num" style="color:var(--red)">' + (byStatus.new || 0) + '</div><div class="stat-label">未掌握</div></div>' +
      '<div class="card stat-card"><div class="stat-num" style="color:var(--amber)">' + (byStatus.reviewing || 0) + '</div><div class="stat-label">复习中</div></div>' +
      '<div class="card stat-card"><div class="stat-num" style="color:var(--green)">' + (byStatus.mastered || 0) + '</div><div class="stat-label">已掌握</div></div>' +
      '<div class="card stat-card"><div class="stat-num">' + state.topics.length + '</div><div class="stat-label">知识点</div></div>' +
      '<div class="card stat-card"><div class="stat-num" style="color:var(--red)">' + missedCount + '</div><div class="stat-label">考试时漏掉的要点 / 共 ' + schemeCount + ' 条</div></div>' +
    '</div>';

    html += '<div class="card pad" style="margin-bottom:14px"><h3>按科目</h3><div class="bars">' +
      Object.keys(bySubject).sort(function (a, b) { return bySubject[b] - bySubject[a]; }).map(function (s) {
        return barRow(s, bySubject[s], subjectMax);
      }).join('') + '</div></div>';

    html += '<div class="card pad" style="margin-bottom:14px"><h3>按错因（可多选，所以总数可能大于错题数）</h3><div class="bars">' +
      CAUSES.map(function (c) {
        return barRow(c.label, byCause[c.k] || 0, causeMax, c.k === 'K' ? 'red' : (c.k === 'M' ? 'amber' : (c.k === 'C' ? 'purple' : '')));
      }).join('') + '</div></div>';

    html += '<div class="card pad"><h3>丢分最多的知识点 Top 10</h3>' +
      (topicArr.length ? '<div class="bars">' + topicArr.map(function (t) {
        return barRow(t.name, t.num, topicMax, 'red');
      }).join('') + '</div>' : '<p class="muted">还没有带知识点的错题。</p>') +
    '</div>';

    box.innerHTML = html;
  }

  // ======================= 作答 / 批改 =======================
  function canAutoGrade() {
    return !!(state.cloud && typeof Cloud !== 'undefined' && Cloud.health && Cloud.health.autoGrade);
  }

  /* 点「查看答案」时：没有答案就让 AI 现算（有作答就先批改，没作答就只生成答案） */
  function ensureAnswer(itemId) {
    if (!itemId) return;
    var it = byId(state.items, 'id', itemId);
    if (!it) return;
    var subs = mySubmissionsFor(itemId);
    if (subs.some(function (s) { return s.status === 'graded' && s.grade; })) return;
    if (!canAutoGrade()) { return; }
    var pending = subs.filter(function (s) { return s.status !== 'graded'; })[0];
    if (pending) { toast('AI 批改中，马上出答案和分数…', 'ok'); gradeNow(pending.id); return; }
    var canEdit = !state.cloud || !!(state.me && (it.ownerId === state.me.id || state.me.role === 'admin'));
    if (!canEdit) { toast('这道题还没有答案', 'err'); return; }
    toast('AI 正在解题，生成标准答案…', 'ok');
    generateAnswer(itemId);
  }

  function generateAnswer(itemId) {
    if (!state.cloud || typeof Cloud === 'undefined') { toast('需要班级服务器模式', 'err'); return; }
    toast('AI 正在解题，生成标准答案…', 'ok');
    Cloud.answer(itemId).then(function (res) {
      return bootData().then(function () {
        openAnswerBox(itemId);
        toast('已生成标准答案' + (res && res.correctAnswer ? '：' + String(res.correctAnswer).slice(0, 30) + '…' : ''), 'ok');
      });
    }).catch(function (e) {
      toast('生成失败：' + (e && e.message ? e.message : e), 'err');
    });
  }

  function loadImageEl(url) {
    return new Promise(function (resolve, reject) {
      var img = new Image();
      img.onload = function () { resolve(img); };
      img.onerror = function () { reject(new Error('图片加载失败')); };
      img.src = url;
    });
  }

  /* AI 自动裁剪图形：定位图形区域 → 裁剪 → 替换原图 */
  function autoCropFigure(itemId) {
    if (!state.cloud || typeof Cloud === 'undefined') { toast('需要班级服务器模式', 'err'); return; }
    var it = byId(state.items, 'id', itemId);
    if (!it || !(it.imageIds || []).length) { toast('这道题没有图片', 'err'); return; }
    if ((it.imageIds || []).length > 1) { return; } // 多页题目不裁剪（否则会把其他页删掉）
    toast('AI 正在定位图形区域…', 'ok');

    Cloud.detectFigure(itemId).then(function (res) {
      if (!res || !res.found || !res.box || !res.box.w || !res.box.h) {
        throw new Error('AI 没找到图形区域，可能这题没有图，或需要手动裁剪');
      }
      return getImageUrl(it.imageIds[0]).then(function (url) {
        if (!url) throw new Error('图片读取失败');
        return loadImageEl(url);
      }).then(function (img) {
        var b = res.box;
        var sx = Math.max(0, Math.round(b.x * img.naturalWidth));
        var sy = Math.max(0, Math.round(b.y * img.naturalHeight));
        var sw = Math.min(img.naturalWidth - sx, Math.round(b.w * img.naturalWidth));
        var sh = Math.min(img.naturalHeight - sy, Math.round(b.h * img.naturalHeight));
        if (sw < 30 || sh < 30) throw new Error('识别出的区域太小，建议手动裁剪');
        var canvas = document.createElement('canvas');
        canvas.width = sw;
        canvas.height = sh;
        canvas.getContext('2d').drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
        return new Promise(function (resolve) { canvas.toBlob(resolve, 'image/jpeg', 0.92); });
      }).then(function (blob) {
        var newId = uid();
        return DataStore.put('images', { id: newId, blob: blob, type: 'image/jpeg', name: '' }).then(function () {
          return cleanImageId(newId).then(function (cid) { return cid || newId; });
        }).then(function (finalId) {
          it.prevImageIds = (it.imageIds || []).slice(); // 备份，便于还原
          it.imageIds = [finalId];
          it.updatedAt = new Date().toISOString();
          return DataStore.put('items', it);
        });
      }).then(function () {
        return bootData().then(function () {
          toast('已自动裁剪出图形（原图已替换）', 'ok');
        });
      });
    }).catch(function (e) {
      toast('自动裁剪失败：' + (e && e.message ? e.message : e), 'err');
    });
  }

  function restoreImage(itemId) {
    var it = byId(state.items, 'id', itemId);
    if (!it || !(it.prevImageIds || []).length) return;
    it.imageIds = it.prevImageIds.slice();
    it.prevImageIds = [];
    it.updatedAt = new Date().toISOString();
    DataStore.put('items', it).then(function (saved) {
      if (saved && saved.id) it = saved;
      return bootData().then(function () { toast('已还原成原图', 'ok'); });
    }).catch(function (e) { toast('还原失败：' + (e && e.message ? e.message : e), 'err'); });
  }

  // ---------- 公式编辑器（作答框插入 LaTeX） ----------
  // ---------- 公式键盘数据（参考 SaveMyExams 分页键盘） ----------
  var FQ_QUICK = [
    { l: '分式', v: '\\frac{}{}' },
    { l: '上标', v: '^{}' },
    { l: '下标', v: '_{}' },
    { l: '根号', v: '\\sqrt{}' },
    { l: '求导', v: '\\frac{dy}{dx}' },
    { l: '积分', v: '\\int_{}^{}\\,dx' },
    { l: '联立方程', v: '\\begin{cases}  \\\\  \\end{cases}' },
    { l: '°C', v: '^\\circ\\text{C}' },
    { l: 'Δ', v: '\\Delta' }
  ];
  var FQ_TABS = [
    { id: 'basic', label: '±×÷°C', keys: [
      { l: '±', v: '\\pm' }, { l: '∓', v: '\\mp' }, { l: '+', v: '+' }, { l: '−', v: '-' }, { l: '×', v: '\\times' }, { l: '÷', v: '\\div' }, { l: '⋅', v: '\\cdot' }, { l: '*', v: '*' },
      { l: '=', v: '=' }, { l: '≠', v: '\\neq' }, { l: '≈', v: '\\approx' }, { l: '≅', v: '\\cong' }, { l: '≡', v: '\\equiv' }, { l: '≃', v: '\\simeq' }, { l: '~', v: '\\sim' }, { l: '%', v: '\\%' },
      { l: '∞', v: '\\infty' }, { l: '<', v: '<' }, { l: '>', v: '>' }, { l: '≤', v: '\\leq' }, { l: '≥', v: '\\geq' }, { l: '≪', v: '\\ll' }, { l: '≫', v: '\\gg' }, { l: '!', v: '!' },
      { l: 'α', v: '\\alpha' }, { l: 'β', v: '\\beta' }, { l: 'γ', v: '\\gamma' }, { l: 'δ', v: '\\delta' }, { l: 'ε', v: '\\epsilon' }, { l: 'ϵ', v: '\\varepsilon' }, { l: 'θ', v: '\\theta' }, { l: 'ϑ', v: '\\vartheta' },
      { l: 'μ', v: '\\mu' }, { l: 'π', v: '\\pi' }, { l: 'ρ', v: '\\rho' }, { l: 'σ', v: '\\sigma' }, { l: 'τ', v: '\\tau' }, { l: 'φ', v: '\\varphi' }, { l: 'ω', v: '\\omega' }, { l: '¬', v: '\\neg' },
      { l: '∀', v: '\\forall' }, { l: '∃', v: '\\exists' }, { l: 'ℂ', v: '\\mathbb{C}' }, { l: 'ℵ', v: '\\aleph' }, { l: 'ℒ', v: '\\mathcal{L}' }, { l: '∅', v: '\\emptyset' }, { l: '∈', v: '\\in' }, { l: '∉', v: '\\notin' },
      { l: '∋', v: '\\ni' }, { l: '∪', v: '\\cup' }, { l: '∩', v: '\\cap' }, { l: '∂', v: '\\partial' }, { l: '∇', v: '\\nabla' }, { l: '√', v: '\\sqrt{}' }, { l: '∛', v: '\\sqrt[3]{}' }, { l: '∜', v: '\\sqrt[4]{}' },
      { l: '°', v: '^\\circ' }, { l: '°C', v: '^\\circ\\text{C}' }, { l: '°F', v: '^\\circ\\text{F}' }, { l: 'Δ', v: '\\Delta' }, { l: '∴', v: '\\therefore' }, { l: '∵', v: '\\because' }, { l: '∷', v: '::' }, { l: '…', v: '\\ldots' },
      { l: '→', v: '\\rightarrow' }, { l: '←', v: '\\leftarrow' }, { l: '↑', v: '\\uparrow' }, { l: '↓', v: '\\downarrow' }, { l: '↔', v: '\\leftrightarrow' }, { l: '⇒', v: '\\Rightarrow' }, { l: '⇔', v: '\\Leftrightarrow' }, { l: '■', v: '\\blacksquare' }
    ] },
    { id: 'num', label: '123', keys: [
      { l: 'x', v: 'x' }, { l: 'n', v: 'n', hint: 'a' }, { l: '7', v: '7' }, { l: '8', v: '8' }, { l: '9', v: '9' }, { l: '÷', v: '\\div' },
      { l: '<', v: '<' }, { l: '>', v: '>' }, { l: '4', v: '4' }, { l: '5', v: '5' }, { l: '6', v: '6' }, { l: '×', v: '\\times' },
      { l: '(', v: '(' }, { l: ')', v: ')' }, { l: '1', v: '1' }, { l: '2', v: '2' }, { l: '3', v: '3' }, { l: '−', v: '-' },
      { l: '0', v: '0' }, { l: '.', v: '.' }, { l: '=', v: '=' }, { l: '+', v: '+' }
    ] },
    { id: 'sym', label: '∞≠∈', keys: [
      { l: '∞', v: '\\infty' }, { l: '≠', v: '\\neq' }, { l: '≤', v: '\\leq' }, { l: '≥', v: '\\geq' }, { l: '≈', v: '\\approx' }, { l: '±', v: '\\pm' },
      { l: '∈', v: '\\in' }, { l: '∉', v: '\\notin' }, { l: '∪', v: '\\cup' }, { l: '∩', v: '\\cap' }, { l: '⊂', v: '\\subset' }, { l: '⊃', v: '\\supset' },
      { l: '∀', v: '\\forall' }, { l: '∃', v: '\\exists' }, { l: '→', v: '\\to' }, { l: '←', v: '\\leftarrow' }, { l: '↔', v: '\\leftrightarrow' }, { l: '⇒', v: '\\Rightarrow' },
      { l: '∫', v: '\\int' }, { l: 'Σ', v: '\\sum' }, { l: 'π', v: '\\pi' }, { l: '°', v: '^\\circ' }, { l: '∠', v: '\\angle' }, { l: '△', v: '\\triangle' },
      { l: '⋅', v: '\\cdot' }, { l: '√', v: '\\sqrt{}' }, { l: '|x|', v: '\\left| \\right|' }, { l: 'lim', v: '\\lim_{}' }, { l: 'sin', v: '\\sin' }, { l: 'cos', v: '\\cos' },
      { l: 'tan', v: '\\tan' }, { l: 'log', v: '\\log' }, { l: 'ln', v: '\\ln' }, { l: 'exp', v: '\\exp' }, { l: 'd/dx', v: '\\frac{d}{dx}' }, { l: '∂', v: '\\partial' }
    ] },
    { id: 'abc', label: 'abc', keys: [
      { l: 'a', v: 'a' }, { l: 'b', v: 'b' }, { l: 'c', v: 'c' }, { l: 'd', v: 'd' }, { l: 'e', v: 'e' }, { l: 'f', v: 'f' },
      { l: 'g', v: 'g' }, { l: 'h', v: 'h' }, { l: 'i', v: 'i' }, { l: 'j', v: 'j' }, { l: 'k', v: 'k' }, { l: 'l', v: 'l' },
      { l: 'm', v: 'm' }, { l: 'n', v: 'n' }, { l: 'o', v: 'o' }, { l: 'p', v: 'p' }, { l: 'q', v: 'q' }, { l: 'r', v: 'r' },
      { l: 's', v: 's' }, { l: 't', v: 't' }, { l: 'u', v: 'u' }, { l: 'v', v: 'v' }, { l: 'w', v: 'w' }, { l: 'x', v: 'x' },
      { l: 'y', v: 'y' }, { l: 'z', v: 'z' }, { l: 'Δx', v: '\\Delta x' }, { l: 'dx', v: '\\,dx' }
    ] },
    { id: 'greek', label: 'αβγ', keys: [
      { l: 'α', v: '\\alpha' }, { l: 'β', v: '\\beta' }, { l: 'γ', v: '\\gamma' }, { l: 'δ', v: '\\delta' }, { l: 'ε', v: '\\epsilon' }, { l: 'ζ', v: '\\zeta' },
      { l: 'η', v: '\\eta' }, { l: 'θ', v: '\\theta' }, { l: 'ι', v: '\\iota' }, { l: 'κ', v: '\\kappa' }, { l: 'λ', v: '\\lambda' }, { l: 'μ', v: '\\mu' },
      { l: 'ν', v: '\\nu' }, { l: 'ξ', v: '\\xi' }, { l: 'π', v: '\\pi' }, { l: 'ρ', v: '\\rho' }, { l: 'σ', v: '\\sigma' }, { l: 'τ', v: '\\tau' },
      { l: 'υ', v: '\\upsilon' }, { l: 'φ', v: '\\phi' }, { l: 'χ', v: '\\chi' }, { l: 'ψ', v: '\\psi' }, { l: 'ω', v: '\\omega' },
      { l: 'Γ', v: '\\Gamma' }, { l: 'Δ', v: '\\Delta' }, { l: 'Θ', v: '\\Theta' }, { l: 'Λ', v: '\\Lambda' }, { l: 'Σ', v: '\\Sigma' },
      { l: 'Φ', v: '\\Phi' }, { l: 'Ψ', v: '\\Psi' }, { l: 'Ω', v: '\\Omega' }
    ] },
    { id: 'matrix', label: 'Matrices', keys: [
      { l: '□ □', v: '\\begin{matrix}  &  \\\\  &  \\end{matrix}' },
      { l: '(□ □)', v: '\\begin{pmatrix}  &  \\\\  &  \\end{pmatrix}' },
      { l: '[□ □]', v: '\\begin{bmatrix}  &  \\\\  &  \\end{bmatrix}' },
      { l: '{□ □}', v: '\\begin{Bmatrix}  &  \\\\  &  \\end{Bmatrix}' },
      { l: '|□ □|', v: '\\begin{vmatrix}  &  \\\\  &  \\end{vmatrix}' },
      { l: '‖□ □‖', v: '\\begin{Vmatrix}  &  \\\\  &  \\end{Vmatrix}' }
    ] }
  ];

  function fqRenderAll() {
    var quick = $('#formula-quick');
    if (quick) {
      quick.innerHTML = FQ_QUICK.map(function (k) {
        return '<button class="fq-key quick" data-fq="' + esc(k.v) + '">' + esc(k.l) + '</button>';
      }).join('');
    }
    state.fqTab = state.fqTab || 'num';
    fqRenderTabs(state.fqTab);
    fqRenderPad(state.fqTab);
  }

  function fqRenderTabs(active) {
    var box = $('#formula-tabs');
    if (!box) return;
    box.innerHTML = FQ_TABS.map(function (t) {
      return '<button class="fq-tab' + (t.id === active ? ' active' : '') + '" data-fqtab="' + t.id + '">' + esc(t.label) + '</button>';
    }).join('');
  }

  function fqRenderPad(tabId) {
    var box = $('#formula-pad');
    if (!box) return;
    var tab = null;
    for (var i = 0; i < FQ_TABS.length; i++) if (FQ_TABS[i].id === tabId) tab = FQ_TABS[i];
    if (!tab) tab = FQ_TABS[0];
    box.innerHTML = tab.keys.map(function (k) {
      return '<button class="fq-key" data-fq="' + esc(k.v) + '">' +
        (k.hint ? '<span class="fq-hint">' + esc(k.hint) + '</span>' : '') +
        '<span class="fq-label">' + esc(k.l) + '</span></button>';
    }).join('');
  }

  function fqPushHistory() {
    var ta = $('#formula-input');
    if (!ta) return;
    state.fqHistory = state.fqHistory || [];
    state.fqHistory.push(ta.value);
    if (state.fqHistory.length > 50) state.fqHistory.shift();
  }

  function openFormulaEditor(itemId, partLabel) {
    state.formulaTarget = itemId;
    state.fqPart = partLabel || null;
    var ta = $('#formula-input');
    if (ta) ta.value = '';
    state.fqHistory = [];
    var ae = document.activeElement;
    state.fqTargetEl = (ae && ae.classList && ae.classList.contains('inline-answer-text')) ? ae : null;
    fqRenderAll();
    renderFormulaPreview();
    showModal('modal-formula');
    if (ta) setTimeout(function () { ta.focus(); }, 60);
  }

  function renderFormulaPreview() {
    var box = $('#formula-preview');
    var ta = $('#formula-input');
    if (!box || !ta) return;
    var src = ta.value.trim();
    if (!src) {
      box.innerHTML = '<span class="muted">公式预览显示在这里</span>';
      return;
    }
    var display = /\\begin\{|\\\\/.test(src);
    if (typeof window.katex === 'undefined') { box.textContent = src; return; }
    try {
      box.innerHTML = window.katex.renderToString(src, { throwOnError: false, displayMode: display, strict: false });
    } catch (e) {
      box.textContent = src;
    }
  }

  function insertAtCursor(ta, text) {
    if (!ta) return;
    var start = ta.selectionStart || 0;
    var end = ta.selectionEnd || 0;
    var val = ta.value;
    ta.value = val.slice(0, start) + text + val.slice(end);
    var caret = start + text.length;
    var braceIdx = text.lastIndexOf('{}');
    if (braceIdx >= 0) caret = start + braceIdx + 1; // 光标放进空花括号
    ta.focus();
    try { ta.setSelectionRange(caret, caret); } catch (e) {}
  }

  function insertFormulaToAnswer() {
    var input = $('#formula-input');
    var src = input ? input.value.trim() : '';
    if (!src) { toast('先输入或点选一个公式', 'err'); return; }
    var ta = null;
    if (state.fqPart) {
      var __card = document.querySelector('article.item-card[data-id="' + state.formulaTarget + '"]');
      ta = __card ? __card.querySelector('.inline-answer-text[data-part="' + state.fqPart + '"]') : null;
    }
    if (!ta) ta = state.fqTargetEl && document.body.contains(state.fqTargetEl) ? state.fqTargetEl : null;
    if (!ta) {
      var card = document.querySelector('article.item-card[data-id="' + state.formulaTarget + '"]');
      ta = card ? card.querySelector('.inline-answer-text') : null;
    }
    if (!ta) { toast('找不到作答框，请重新点「✍️ 作答」', 'err'); return; }
    if (ta.classList && ta.classList.contains('rich-answer')) {
      ta.focus();
      insertMathFieldAtCaret();
      showFormulaDock();
      hideModal('modal-formula');
      toast('已插入公式框，可直接输入或用底部符号栏', 'ok');
      return;
    }
    var display = /\\begin\{|\\\\/.test(src);
    var snippet = display ? ('$$\n' + src + '\n$$') : ('$' + src + '$');
    insertAtCursor(ta, snippet);
    hideModal('modal-formula');
    toast('公式已插入作答框', 'ok');
  }

  function tagItem(itemId) {
    if (!state.cloud || typeof Cloud === 'undefined') { toast('需要班级服务器模式', 'err'); return; }
    toast('AI 正在判断 IB 知识点…', 'ok');
    Cloud.tag(itemId).then(function (res) {
      return bootData().then(function () {
        var names = ((res && res.topics) || []).join(' / ');
        toast('已识别：' + ((res && res.subject) || '') + ' · ' + names +
          ((res && res.added && res.added.length) ? '（新增 ' + res.added.length + ' 个知识点）' : ''), 'ok');
      });
    }).catch(function (e) {
      toast('识别失败：' + (e && e.message ? e.message : e), 'err');
    }).then(function () {
      if (state.transcribing) delete state.transcribing[itemId];
      renderCurrent();
      autoOutlineTag(itemId);
    });
  }

  function copyItemQuestion(itemId) {
    var it = byId(state.items, 'id', itemId);
    if (!it || !it.question) { toast('这道题还没有文字', 'err'); return; }
    copyText(it.question).then(function (ok) {
      toast(ok ? '题目文字已复制，可直接粘贴' : '复制失败，请手动选中复制', ok ? 'ok' : 'err');
    });
  }

  function removeItemImages(itemId) {
    var it = byId(state.items, 'id', itemId);
    if (!it) return;
    if (!confirm('删除这道题的原图？\n\n⚠️ 如果题目里有图形（几何图 / 函数图像 / 实验装置图），删除后 AI 就看不到图形了，批改和生成答案会不准确。\n建议：只有纯文字题才删。\n\n（题干文字会保留）')) return;
    it.imageIds = [];
    it.updatedAt = new Date().toISOString();
    DataStore.put('items', it).then(function (saved) {
      if (saved && saved.id) it = saved;
      state.items = state.items.filter(function (x) { return x.id !== it.id; });
      state.items.push(it);
      renderCurrent();
      toast('原图已删除，题目只保留文字', 'ok');
    }).catch(function (e) {
      toast('删除失败：' + (e && e.message ? e.message : e), 'err');
    });
  }

  function cropImageId(imgId, box) {
    return getImageUrl(imgId).then(function (url) {
      if (!url) return null;
      return loadImageEl(url);
    }).then(function (img) {
      var sx = Math.max(0, Math.round(box.x * img.naturalWidth));
      var sy = Math.max(0, Math.round(box.y * img.naturalHeight));
      var sw = Math.min(img.naturalWidth - sx, Math.round(box.w * img.naturalWidth));
      var sh = Math.min(img.naturalHeight - sy, Math.round(box.h * img.naturalHeight));
      if (sw < 30 || sh < 30) return null;
      var canvas = document.createElement('canvas');
      canvas.width = sw;
      canvas.height = sh;
      canvas.getContext('2d').drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
      return new Promise(function (resolve) { canvas.toBlob(resolve, 'image/jpeg', 0.92); });
    }).then(function (blob) {
      if (!blob) return null;
      var newId = uid();
      return DataStore.put('images', { id: newId, blob: blob, type: 'image/jpeg', name: '' }).then(function () { return newId; })
        .then(function (id) { return cleanImageId(id).then(function (cid) { return cid || id; }); });
    }).catch(function () { return null; });
  }

  // 去底色：灰度 + Otsu 阈值 → 白底黑线（保留 / 生成 PNG）
  function cleanImageId(imgId) {
    return getImageUrl(imgId).then(function (url) {
      if (!url) return null;
      return loadImageEl(url);
    }).then(function (img) {
      var w = img.naturalWidth, h = img.naturalHeight;
      var maxSide = 1800;
      var scale = Math.min(1, maxSide / Math.max(w, h));
      var cw = Math.max(1, Math.round(w * scale)), ch = Math.max(1, Math.round(h * scale));
      var canvas = document.createElement('canvas');
      canvas.width = cw; canvas.height = ch;
      var ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, cw, ch);
      var im = ctx.getImageData(0, 0, cw, ch), d = im.data;
      var hist = new Array(256).fill(0);
      var i, lum;
      for (i = 0; i < d.length; i += 4) {
        lum = (0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]) | 0;
        hist[lum]++;
      }
      var total = cw * ch, sum = 0;
      for (var t = 0; t < 256; t++) sum += t * hist[t];
      var sumB = 0, wB = 0, maxVar = 0, threshold = 127;
      for (var t2 = 0; t2 < 256; t2++) {
        wB += hist[t2]; if (!wB) continue;
        var wF = total - wB; if (!wF) break;
        sumB += t2 * hist[t2];
        var mB = sumB / wB, mF = (sum - sumB) / wF;
        var between = wB * wF * (mB - mF) * (mB - mF);
        if (between > maxVar) { maxVar = between; threshold = t2; }
      }
      // 阈值稍微偏白一点，保证浅灰背景变纯白；深色保持黑
      for (i = 0; i < d.length; i += 4) {
        lum = (0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]) | 0;
        var v = lum > threshold ? 255 : 0;
        d[i] = v; d[i + 1] = v; d[i + 2] = v; d[i + 3] = 255;
      }
      ctx.putImageData(im, 0, 0);
      return new Promise(function (resolve) { canvas.toBlob(resolve, 'image/png'); });
    }).then(function (blob) {
      if (!blob) return null;
      var newId = uid();
      return DataStore.put('images', { id: newId, blob: blob, type: 'image/png', name: '' }).then(function () { return newId; });
    }).catch(function () { return null; });
  }

  function cleanItemImages(itemId) {
    var it = byId(state.items, 'id', itemId);
    if (!it || !(it.imageIds || []).length) { toast('这道题没有图片', 'err'); return; }
    toast('正在去底色…', 'ok');
    var oldIds = it.imageIds.slice();
    Promise.all(oldIds.map(function (id) { return cleanImageId(id); })).then(function (newIds) {
      if (newIds.some(function (x) { return !x; })) throw new Error('处理失败');
      it.prevImageIds = (it.prevImageIds || []).concat(oldIds.filter(function (id) { return (it.prevImageIds || []).indexOf(id) < 0; }));
      it.imageIds = newIds;
      it.updatedAt = new Date().toISOString();
      return DataStore.put('items', it);
    }).then(function () {
      return bootData().then(function () { renderCurrent(); toast('已去除底色（白底黑线）', 'ok'); });
    }).catch(function (e) { toast('去底色失败：' + (e && e.message ? e.message : e), 'err'); });
  }

  function svgToPngBlob(svgText) {
    return new Promise(function (resolve, reject) {
      var blob = new Blob([svgText], { type: 'image/svg+xml;charset=utf-8' });
      var url = URL.createObjectURL(blob);
      var img = new Image();
      img.onload = function () {
        var w = img.naturalWidth || 840, h = img.naturalHeight || 420;
        var c = document.createElement('canvas'); c.width = w; c.height = h;
        var ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);
        URL.revokeObjectURL(url);
        c.toBlob(function (b) { resolve(b); }, 'image/png');
      };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('SVG 渲染失败')); };
      img.src = url;
    });
  }

  function redrawItemImage(itemId) {
    var it = byId(state.items, 'id', itemId);
    if (!it || !(it.imageIds || []).length) { toast('这道题没有图片', 'err'); return; }
    toast('GLM 正在看图并重绘（需要十几秒）…', 'ok');
    Cloud.redraw(itemId).then(function (res) {
      if (!res || !res.ok || !res.svg) throw new Error((res && res.error) || '没拿到 SVG');
      return svgToPngBlob(res.svg).then(function (blob) {
        var nid = uid();
        return DataStore.put('images', { id: nid, blob: blob, type: 'image/png', name: '' }).then(function () {
          it.prevImageIds = (it.prevImageIds || []).concat(it.imageIds);
          it.imageIds = [nid];
          it.updatedAt = new Date().toISOString();
          return DataStore.put('items', it);
        });
      });
    }).then(function () {
      return bootData().then(function () { renderCurrent(); toast('已用 GLM 重绘图片（原图可用「↩ 还原原图」找回）', 'ok'); });
    }).catch(function (e) { toast('AI 重绘失败：' + (e && e.message ? e.message : e), 'err'); });
  }

  function autoCropFromPages(itemId) {
    var it = byId(state.items, 'id', itemId);
    if (!it) return;
    var ids = (it.imageIds || []).slice();
    if (!ids.length) return;
    toast('正在从卷子照片里裁出图形…', 'ok');
    (async function () {
      var cropped = null;
      for (var i = 0; i < ids.length; i++) {
        try {
          var res = await Cloud.detectFigure(itemId, ids[i]);
          if (res && res.found && res.box && res.box.w > 0.03 && res.box.h > 0.03) {
            cropped = await cropImageId(ids[i], res.box);
            if (cropped) break;
          }
        } catch (e) {}
      }
      it = byId(state.items, 'id', itemId) || it;
      it.prevImageIds = ids;
      // 裁到图形就只留图形；没裁到就保留原图（不能把图片弄丢）
      it.imageIds = cropped ? [cropped] : ids;
      it.updatedAt = new Date().toISOString();
      DataStore.put('items', it).then(function () {
        return bootData();
      }).then(function () {
        toast(cropped ? '已保留裁剪后的图形，卷子照片已移除' : '未检测到图形，卷子照片已移除', 'ok');
      }).catch(function (e) {
        toast('处理图片失败：' + (e && e.message ? e.message : e), 'err');
      });
    })();
  }

  function addPartImages(itemId, label, fileList) {
    var it = byId(state.items, 'id', itemId);
    if (!it) return;
    var files = Array.prototype.slice.call(fileList || []).filter(function (f) { return f && /^image\//.test(f.type || ''); });
    if (!files.length) return;
    toast('正在上传图片…', 'ok');
    Promise.all(files.map(compressImage)).then(function (blobs) {
      var writes = blobs.map(function (b) {
        var id = uid();
        return DataStore.put('images', { id: id, blob: b, type: 'image/jpeg', name: '' }).then(function () { return id; });
      });
      return Promise.all(writes);
    }).then(function (ids) {
      it.partAnswerImageIds = it.partAnswerImageIds || {};
      it.partAnswerImageIds[label] = (it.partAnswerImageIds[label] || []).concat(ids);
      it.updatedAt = new Date().toISOString();
      return DataStore.put('items', it).then(function (saved) {
        if (saved && saved.id) it = Object.assign(it, saved);
        state.items = state.items.filter(function (x) { return x.id !== it.id; });
        state.items.push(it);
        renderCurrent();
        toast('已添加 (' + label + ') 的作答图片', 'ok');
      });
    }).catch(function (e) {
      toast('上传失败：' + (e && e.message ? e.message : e), 'err');
    });
  }

  function solvePart(itemId, label, withAnswer) {
    if (!state.cloud || typeof Cloud === 'undefined') { toast('需要班级服务器模式', 'err'); return; }
    var it = byId(state.items, 'id', itemId);
    if (!it) return;
    var parts = questionParts(it.question || '');
    var part = null;
    for (var i = 0; i < parts.length; i++) if (parts[i].label === label) part = parts[i];
    var body = part ? part.body : '';
    var card = document.querySelector('article.item-card[data-id="' + itemId + '"]');
    var ta = card ? card.querySelector('.inline-answer-text[data-part="' + label + '"]') : null;
    var answerText = withAnswer && ta ? readAnswerValue(ta).trim() : '';
    if (withAnswer && !answerText) { toast('先在 (' + label + ') 框里写下答案再批改', 'err'); return; }
    toast('AI 正在处理 (' + label + ') 小题…', 'ok');
    var ansImgs = (it.partAnswerImageIds || {})[label] || [];
    Cloud.solvePart(itemId, label, body, answerText, ansImgs).then(function (res) {
      it.partResults = it.partResults || {};
      it.partResults[label] = Object.assign({ mode: withAnswer ? 'grade' : 'answer', at: new Date().toISOString() }, res);
      it.updatedAt = new Date().toISOString();
      return DataStore.put('items', it).then(function (saved) {
        if (saved && saved.id) it = Object.assign(it, saved);
        state.items = state.items.filter(function (x) { return x.id !== it.id; });
        state.items.push(it);
        renderCurrent();
        toast('(' + label + ') 已完成', 'ok');
      });
    }).catch(function (e) {
      toast('失败：' + (e && e.message ? e.message : e), 'err');
    });
  }

  // 识别到多道题时，拆成多条错题
  // AI 批量分类（科目 + 知识点 + 错因）
  // 一键重新识别：重裁图形 + 重新分类（不重传）
  function reprocessAll() {
    if (!state.cloud || typeof Cloud === 'undefined') { toast('需要班级服务器模式', 'err'); return; }
    if (!confirm('将对全部 ' + state.items.length + ' 道错题重新识别（重裁图形 + 重分类），可能需要几分钟。继续？')) return;
    var list = state.items.slice();
    var done = 0, fixedImg = 0, tagged = 0;
    toast('开始重新识别，共 ' + list.length + ' 道…', 'ok');
    list.reduce(function (p, it) {
      return p.then(function () {
        var srcId = ((it.ocrImageIds || [])[0] || (it.prevImageIds || [])[0] || (it.imageIds || [])[0]);
        var step = Promise.resolve();
        if (srcId) {
          step = Cloud.detectFigure(it.id, srcId, it.question || '').then(function (res) {
            if (res && res.found && res.box && res.box.w > 0.02 && res.box.h > 0.02) {
              return cropImageId(srcId, res.box).then(function (newId) {
                if (!newId) return null;
                it.imageIds = [newId];
                it.prevImageIds = [srcId];
                it.updatedAt = new Date().toISOString();
                fixedImg++;
                return DataStore.put('items', it);
              });
            }
            // 没找到真图：如果当前图是错误裁剪，清掉
            if ((it.imageIds || []).length) {
              it.prevImageIds = (it.prevImageIds || []).concat(it.imageIds || []);
              it.imageIds = [];
              it.updatedAt = new Date().toISOString();
              return DataStore.put('items', it);
            }
            return null;
          }).catch(function () { return null; });
        }
        return step.then(function () {
          return Cloud.tag(it.id).then(function () { tagged++; }).catch(function () {});
        }).then(function () {
          done++;
          if (done % 3 === 0 || done === list.length) {
            toast('重新识别中 ' + done + ' / ' + list.length + '（重裁 ' + fixedImg + '）', 'ok');
          }
        });
      });
    }, Promise.resolve()).then(function () {
      return bootData();
    }).then(function () {
      renderCurrent();
      toast('完成：' + done + ' 道，重裁 ' + fixedImg + ' 张图，更新分类 ' + tagged + ' 道', 'ok');
    }).catch(function (e) {
      toast('处理中断：' + (e && e.message ? e.message : e), 'err');
    });
  }

  function classifyAllItems() {
    if (!state.cloud || typeof Cloud === 'undefined') { toast('需要班级服务器模式', 'err'); return; }
    var todo = state.items.slice();
    if (!todo.length) { toast('没有需要分类的题目', 'ok'); return; }
    var i = 0, done = 0;
    toast('开始 AI 分类，共 ' + todo.length + ' 道，请稍候…', 'ok');
    function next() {
      if (i >= todo.length) {
        toast('分类完成：' + done + ' / ' + todo.length, 'ok');
        // 先确保设备指纹已生成（老用户也要上报机器码）
  if (typeof Cloud !== 'undefined' && Cloud.getDeviceId) {
    try { Cloud.getDeviceId(); } catch (e) {}
  }
  bootData().then(function () {
    startAutoSync(); renderCurrent(); });
        return;
      }
      var it = todo[i++];
      Cloud.tag(it.id).then(function (res) {
        done++;
        var c = (res && res.causes && res.causes[0]) ? res.causes[0] : null;
        toast('已分类 ' + done + '/' + todo.length + '：' + (res.subject || '') + (c ? ' · ' + c.type + ' ' + (c.reason || '') : ''), 'ok');
      }).catch(function () {}).then(function () {
        setTimeout(next, 300);
      });
    }
    next();
  }

  // ---------- 导入选题 ----------
  // 按表单题号自动导入（留空=全部）
  // GLM 后处理：仍挂着整页照片的题 → 逐题问 GLM 图形位置；有框裁剪，没框去掉整页照片
  function autoRefinePageImages(targets, pageImgId) {
    if (!pageImgId) return Promise.resolve();
    var left = targets.filter(function (t) { return (t.item.imageIds || []).length === 1 && t.item.imageIds[0] === pageImgId; });
    return left.reduce(function (p, t) {
      return p.then(function () {
        return Cloud.detectFigure(t.item.id, pageImgId, t.qText).then(function (r) {
          if (r && r.found && r.box && r.box.w >= 0.02 && r.box.h >= 0.02) {
            return cropImageId(pageImgId, r.box).then(function (newId) {
              if (!newId) return null;
              t.item.imageIds = [newId];
              t.item.updatedAt = new Date().toISOString();
              return DataStore.put('items', t.item);
            });
          }
          // GLM 认为没有图形 → 去掉整页照片（原图仍在 ocr/prev 里可还原）
          t.item.imageIds = [];
          t.item.prevImageIds = [pageImgId];
          t.item.updatedAt = new Date().toISOString();
          return DataStore.put('items', t.item);
        }).catch(function () { return null; });
      });
    }, Promise.resolve());
  }

  function autoImportQuestions(itemId, questions) {
    var it = byId(state.items, 'id', itemId);
    if (!it || !questions || !questions.length) return;
    var raw = String(it.pickNums || '').trim();
    var printed = questions.map(function (q) {
      var m = String(q || '').match(/^\s*(\d{1,2})\s*[.)、]/);
      return m ? parseInt(m[1], 10) : null;
    });
    var idxs = [];
    if (!raw) {
      for (var i = 0; i < questions.length; i++) idxs.push(i);
    } else {
      raw.split(/[,，\s]+/).forEach(function (x) {
        var num = parseInt(x, 10);
        if (isNaN(num)) return;
        var idx = printed.indexOf(num);
        if (idx < 0) idx = Math.min(questions.length, Math.max(1, num)) - 1;
        if (idx >= 0 && idxs.indexOf(idx) < 0) idxs.push(idx);
      });
      if (!idxs.length) { for (var j = 0; j < questions.length; j++) idxs.push(j); }
    }

    var pageImgId = (it.imageIds || [])[0] || null;
    it.question = questions[idxs[0]] || it.question;
    it.status = it.status || 'new';
    it.updatedAt = new Date().toISOString();
    it.imageIds = [];
    it.prevImageIds = pageImgId ? [pageImgId] : [];
    var targets = [{ item: it, qText: questions[idxs[0]] }];

    var chain = DataStore.put('items', it);
    idxs.slice(1).forEach(function (k) {
      var copy = {
        id: uid(), subject: it.subject, date: it.date, difficulty: it.difficulty,
        source: it.source, topics: [], causes: [], question: questions[k], imageIds: [],
        prevImageIds: pageImgId ? [pageImgId] : [], status: 'new',
        createdAt: new Date().toISOString(), updatedAt: new Date().toISOString()
      };
      targets.push({ item: copy, qText: questions[k] });
      chain = chain.then(function () { return DataStore.put('items', copy); });
    });

    // 先让 AI 找出整页所有图形，再按题目顺序分配并裁剪
    chain = chain.then(function () {
      if (!pageImgId) return null;
      return Cloud.detectFigures(it.id, pageImgId).then(function (res) {
        var boxes = (res && res.boxes) || [];
        // 哪些题需要图：题干里提到图/表/曲线，或 OCR 给了图像描述占位
        var need = targets.filter(function (t) {
          return /diagram|figure|graph|table|chart|curve|shown|below|above|\[.*(diagram|graph|chart|figure)/i.test(String(t.qText || ''));
        });
        if (!need.length) need = targets.slice();
        var seq = Promise.resolve();
        need.forEach(function (t, i) {
          var box = boxes[i];
          seq = seq.then(function () {
            if (box) {
              return cropImageId(pageImgId, box).then(function (newId) {
                if (!newId) return null;
                t.item.imageIds = [newId];
                t.item.updatedAt = new Date().toISOString();
                return DataStore.put('items', t.item);
              });
            }
            // 没有框：退化为按题干定位一次
            return Cloud.detectFigure(t.item.id, pageImgId, t.qText).then(function (r2) {
              if (!r2 || !r2.found || !r2.box || r2.box.w < 0.02) return null;
              return cropImageId(pageImgId, r2.box).then(function (id2) {
                if (!id2) return null;
                t.item.imageIds = [id2];
                t.item.updatedAt = new Date().toISOString();
                return DataStore.put('items', t.item);
              });
            }).catch(function () { return null; });
          });
        });
        return seq.then(function () {
          // 有图但最终没贴上 → 回退整页图，保证图不丢
          var fix = targets.filter(function (t) {
            return !(t.item.imageIds || []).length &&
              /diagram|figure|graph|table|chart|curve|shown below|\[图\]|如图|图中/i.test(String(t.qText || ''));
          });
          return fix.reduce(function (p3, t) {
            return p3.then(function () {
              t.item.imageIds = [pageImgId];
              t.item.updatedAt = new Date().toISOString();
              return DataStore.put('items', t.item);
            });
          }, Promise.resolve());
        }).then(function () { return autoRefinePageImages(targets, pageImgId); });
      }).catch(function () { return null; });
    });

    chain.then(function () { return bootData(); }).then(function () {
      renderCurrent();
      var nums = printed.map(function (x, i) { return x != null ? x : ('#' + (i + 1)); }).join('、');
      toast('识别到 ' + questions.length + ' 道大题（题号 ' + nums + '），已导入 ' + idxs.length + ' 道并裁剪对应图形', 'ok');
      setTimeout(function () { autoClassifyQueue(targets.map(function (t) { return t.item.id; })); }, 500);
    }).catch(function (e) { toast('导入失败：' + (e && e.message ? e.message : e), 'err'); });
  }

  function openPickModal(itemId, questions) {
    state.pick = { itemId: itemId, questions: questions, selected: questions.map(function (_, i) { return i; }) };
    var box = $('#pick-list');
    if (box) {
      box.innerHTML = questions.map(function (q, i) {
        var first = String(q || '').split('\n').slice(0, 2).join(' ').slice(0, 90);
        return '<div class="pick-item"><span class="pick-no">第 ' + (i + 1) + ' 题</span>' +
          '<span class="pick-text">' + esc(first) + '</span></div>';
      }).join('');
    }
    var inp = $('#pick-nums');
    var itPick = byId(state.items, 'id', itemId);
    if (inp) inp.value = (itPick && itPick.pickNums) ? itPick.pickNums : '';
    showModal('modal-pick');
  }

  function pickSelectedIndices() {
    var total = (state.pick && state.pick.questions.length) || 0;
    var inp = $('#pick-nums');
    var val = inp ? inp.value.trim() : '';
    if (!val) {
      var all = [];
      for (var k = 0; k < total; k++) all.push(k);
      return all;   // 留空 = 全部导入
    }
    if (val) {
      var nums = val.split(/[,，\s]+/).map(function (x) { return parseInt(x, 10); }).filter(function (x) { return !isNaN(x); });
      var total = (state.pick && state.pick.questions.length) || 0;
      var out = [];
      nums.forEach(function (x) {
        var idx = Math.min(total, Math.max(1, x)) - 1;
        if (idx >= 0 && out.indexOf(idx) < 0) out.push(idx);
      });
      return out;
    }
    var boxes = $$('#pick-list input[data-pick-i]');
    return boxes.filter(function (b) { return b.checked; }).map(function (b) { return parseInt(b.getAttribute('data-pick-i'), 10); });
  }

  function importPickedQuestions() {
    var ctx = state.pick;
    if (!ctx) return;
    var idxs = pickSelectedIndices();
    if (!idxs.length) { toast('至少选一道题', 'err'); return; }
    var it = byId(state.items, 'id', ctx.itemId);
    if (!it) { toast('原题不存在', 'err'); return; }
    var qs = ctx.questions;
    it.question = qs[idxs[0]] || it.question;
    it.updatedAt = new Date().toISOString();
    var chain = DataStore.put('items', it);
    idxs.slice(1).forEach(function (i) {
      chain = chain.then(function () {
        return DataStore.put('items', {
          id: uid(), subject: it.subject, date: it.date, difficulty: it.difficulty,
          source: it.source, topics: [], causes: [], question: qs[i], imageIds: [],
          status: 'new', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString()
        });
      });
    });
    chain.then(function () { return bootData(); }).then(function () {
      closeModal('modal-pick');
      renderCurrent();
      toast('已导入 ' + idxs.length + ' 道大题', 'ok');
      state.pick = null;
    }).catch(function (e) { toast('导入失败：' + (e && e.message ? e.message : e), 'err'); });
  }

  // ---------- 题库自动同步（不用刷新） ----------
  var AUTO_SYNC_TIMER = null;
  function startAutoSync() {
    if (AUTO_SYNC_TIMER) return;
    AUTO_SYNC_TIMER = setInterval(function () {
      if (!state.cloud || !state.me) return;
      var ae = document.activeElement;
      if (ae && (ae.tagName === 'MATH-FIELD' || ae.tagName === 'TEXTAREA' || ae.tagName === 'INPUT')) return;
      if (document.querySelector('.modal:not(.hidden)')) return;
      Cloud.bootstrap().then(function (data) {
        var before = (state.items || []).map(function (x) { return x.id + ':' + (x.updatedAt || ''); }).join('|');
        if (data && data.me) state.me = data.me;
        applyCollections(data || {});
        var after = (state.items || []).map(function (x) { return x.id + ':' + (x.updatedAt || ''); }).join('|');
        if (after !== before) { rebuildFilters(); renderCurrent(); }
      }).catch(function () {});
    }, 15000);
  }

  function splitIntoItems(itemId, questions) {
    var it = byId(state.items, 'id', itemId);
    if (!it) return;
    var extras = questions.slice(1);
    var chain = Promise.resolve();
    extras.forEach(function (q) {
      chain = chain.then(function () {
        var copy = {
          id: uid(),
          subject: it.subject,
          date: it.date,
          difficulty: it.difficulty,
          source: it.source,
          topics: (it.topics || []).slice(),
          causes: [],
          question: q,
          imageIds: [],
          status: 'new',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString()
        };
        return DataStore.put('items', copy);
      });
    });
    chain.then(function () { return bootData(); }).then(function () {
      renderCurrent();
      toast('识别到 ' + questions.length + ' 道题，已拆分为 ' + questions.length + ' 条', 'ok');
    }).catch(function (e) {
      toast('拆分失败：' + (e && e.message ? e.message : e), 'err');
    });
  }

  function transcribeItem(itemId) {
    if (!state.cloud || typeof Cloud === 'undefined') { toast('图片转文字需要班级服务器模式', 'err'); return; }
    state.transcribing = state.transcribing || {};
    state.transcribing[itemId] = true;
    renderCurrent();
    toast('正在识别图片文字，请稍候…', 'ok');
    Cloud.transcribe(itemId).then(function (res) {
      return bootData().then(function () {
        if (res && Array.isArray(res.questions) && res.questions.length > 1) {
          autoImportQuestions(itemId, res.questions);
          return;
        }
        if (res && res.keptOld) {
          toast('这次没识别到文字，已保留原题干（建议换个角度重拍再试）', 'err');
          return;
        }
        if (res && res.imageRemoved) {
          toast('已转成文字；AI 判断这题不含图表，已自动移除原图', 'ok');
          return;
        }
        var cur = byId(state.items, 'id', itemId);
        // 多页（>=2 张）视为卷子照片：文字已提取，自动移除照片让卡片干净
        if (cur && (cur.imageIds || []).length > 1) {
          autoCropFromPages(itemId);
          return;
        }
        if (cur && (cur.imageIds || []).length === 1) {
          toast('已转成文字，正在自动裁剪图形…', 'ok');
          setTimeout(function () { autoCropFigure(itemId); }, 200);
        } else {
          toast('已转成文字（多页题目已全部保留）', 'ok');
        }
      });
    }).catch(function (e) {
      toast('识别失败：' + (e && e.message ? e.message : e), 'err');
    }).then(function () {
      if (state.transcribing) delete state.transcribing[itemId];
      renderCurrent();
      autoClassifyItem(itemId);
    });
  }

  function openAnswerBox(itemId) {
    var box = document.getElementById('ans-' + itemId);
    var btn = document.querySelector('[data-action="reveal-card"][data-item="' + itemId + '"]');
    if (box) box.classList.remove('hidden');
    if (btn) btn.textContent = '🙈 收起答案';
  }

  function gradeNow(submissionId) {
    if (!state.cloud || typeof Cloud === 'undefined') { toast('实时批改需要班级服务器模式', 'err'); return; }
    var sub0 = byId(state.submissions, 'id', submissionId);
    var qid = sub0 && sub0.questionId;
    toast('AI 批改中，请稍候…', 'ok');
    Cloud.grade(submissionId).then(function () {
      return bootData();
    }).then(function () {
      if (qid) openAnswerBox(qid);
      toast('批改完成，结果已显示', 'ok');
      renderCurrent();
      try { if (state.physModal && state.physModal.id === qid) openPhysAnswerModal(state.physModal.id, state.physModal.qno, state.physModal.mode); } catch (e) {}
    }).catch(function (e) {
      toast('批改失败：' + (e && e.message ? e.message : e), 'err');
    });
  }

  // ---------- 账号管理 ----------
  function renderBannedDevices() {
    if (!state.cloud || !state.me || state.me.role !== 'admin') return;
    var box = $('#banned-list');
    var st = $('#banned-status');
    if (!box) return;
    if (st) st.textContent = '加载中…';
    Cloud.listBannedDevices().then(function (list) {
      list = list || [];
      if (st) st.textContent = '共 ' + list.length + ' 台设备被封';
      if (!list.length) { box.innerHTML = '<p class="muted">暂无封禁设备</p>'; return; }
      box.innerHTML = '<table class="admin-users"><thead><tr><th>设备码</th><th>账号</th><th>封禁时间</th><th>操作</th></tr></thead><tbody>' +
        list.map(function (d) {
          return '<tr><td><code>' + esc(d.id) + '</code></td><td>' + esc(d.username || '') + '</td><td>' + esc(String(d.at || '').slice(0, 19).replace('T', ' ')) + '</td>' +
            '<td><button class="link" data-action="unban-device" data-device="' + esc(d.id) + '">解封</button></td></tr>';
        }).join('') + '</tbody></table>';
    }).catch(function (e) {
      if (st) st.textContent = '加载失败：' + (e && e.message ? e.message : e);
    });
  }

  function renderAdminUsers() {
    if (!state.cloud || !state.me || state.me.role !== 'admin') return;
    var box = $('#admin-user-list');
    var st = $('#admin-users-status');
    if (!box) return;
    if (st) st.textContent = '加载中…';
    Cloud.listUsers().then(function (users) {
      var list = users || [];
      if (st) st.textContent = '共 ' + list.length + ' 个账号';
      box.innerHTML = '<table class="admin-users"><thead><tr><th>用户名</th><th>角色</th><th>状态</th><th>设备</th><th>注册时间</th><th>操作</th></tr></thead><tbody>' +
        list.map(function (u) {
          var created = u.createdAt ? String(u.createdAt).slice(0, 10) : '-';
          var isMe = (state.me && u.id === state.me.id);
          return '<tr><td>' + esc(u.displayName || u.username) + (isMe ? ' <span class="badge topic">我</span>' : '') + (u.displayName && u.displayName !== u.username ? '<span class="muted"> (' + esc(u.username) + ')</span>' : '') + '</td>' +
            '<td>' + (u.role === 'admin' ? '管理员' : '学生') + '</td>' +
            '<td>' + (u.disabled ? '<span class="badge cause">已封号</span>' : '<span class="badge topic">正常</span>') + '</td>' +
            '<td>' + (u.deviceCount ? (u.deviceCount + ' 台') : '<span class="muted">未记录</span>') + '</td>' +
            '<td>' + esc(created) + '</td>' +
            '<td class="admin-user-ops">' +
              '<button class="link" data-action="admin-user-rename" data-id="' + esc(u.id) + '" data-name="' + esc(u.displayName || '') + '">改名</button>' +
              '<button class="link" data-action="admin-user-rename-login" data-id="' + esc(u.id) + '" data-username="' + esc(u.username || '') + '">改登录名</button>' +
              '<button class="link" data-action="admin-user-role" data-id="' + esc(u.id) + '" data-role="' + (u.role === 'admin' ? 'student' : 'admin') + '">' + (u.role === 'admin' ? '取消管理员' : '设为管理员') + '</button>' +
              (isMe ? '' : '<button class="link ' + (u.disabled ? '' : 'danger') + '" data-action="admin-user-ban" data-id="' + esc(u.id) + '" data-ban="' + (u.disabled ? '0' : '1') + '">' + (u.disabled ? '解封' : '封号（含设备）') + '</button>') +
            '</td></tr>';
        }).join('') + '</tbody></table>';
    }).catch(function (e) {
      if (st) st.textContent = '加载失败：' + (e && e.message ? e.message : e);
    });
  }

  function loadGradeConfig() {
    if (!state.cloud || !state.me || state.me.role !== 'admin') return;
    if (typeof Cloud === 'undefined' || !Cloud.getConfig) return;
    var st = $('#cfg-status');
    if (st) st.textContent = '检测中…';
    Cloud.getConfig().then(function (c) {
      $('#cfg-base').value = c.base || '';
      $('#cfg-model').value = c.model || '';
      $('#cfg-key').value = '';
      if (st) st.textContent = c.hasKey ? ('已配置：' + c.keyMask + '（Key 留空保存不会覆盖）') : '还没有配置 Key，实时批改未开启';
    }).catch(function (e) {
      if (st) st.textContent = '读取配置失败：' + (e && e.message ? e.message : e);
    });
  }

  function toggleAnswerBox(itemId) {
    var box = document.getElementById('ansbox-' + itemId);
    if (!box) return;
    box.classList.toggle('hidden');
    if (!box.classList.contains('hidden')) {
      var ta = box.querySelector('.inline-answer-text');
      if (ta) {
        ta.focus();
        if (ta.value.trim() && !confirm('这道题你已经写了草稿，要重新写吗？\n点「取消」保留草稿。')) {
          box.classList.add('hidden');
        }
      }
    }
  }

  function cancelAnswerBox(itemId) {
    var box = document.getElementById('ansbox-' + itemId);
    if (box) box.classList.add('hidden');
  }

  function addAnswerImages(itemId, fileList) {
    var files = Array.prototype.slice.call(fileList || []).filter(function (f) {
      return f && /^image\//.test(f.type || '');
    });
    if (!files.length) return;
    Promise.all(files.map(compressImage)).then(function (blobs) {
      var arr = state.answerImages[itemId] = state.answerImages[itemId] || [];
      blobs.forEach(function (b) { arr.push({ blob: b, url: URL.createObjectURL(b) }); });
      renderAnswerThumbs(itemId);
    }).catch(function (e) {
      toast('图片处理失败：' + (e && e.message ? e.message : e), 'err');
    });
  }

  function renderAnswerThumbs(itemId) {
    var box = document.getElementById('athumb-' + itemId);
    if (!box) return;
    var arr = state.answerImages[itemId] || [];
    box.innerHTML = arr.map(function (im, i) {
      return '<span class="ans-thumb"><img src="' + esc(im.url) + '" alt="">' +
        '<button type="button" data-action="rm-answer-image" data-id="' + esc(itemId) + '" data-idx="' + i + '">✕</button></span>';
    }).join('');
  }

  function clearAnswerImages(itemId) {
    (state.answerImages[itemId] || []).forEach(function (im) {
      if (im.url && im.url.indexOf('blob:') === 0) URL.revokeObjectURL(im.url);
    });
    delete state.answerImages[itemId];
    renderAnswerThumbs(itemId);
  }

  function submitInlineAnswer(itemId) {
    var it = byId(state.items, 'id', itemId);
    if (!it) return;
    var box = document.getElementById('ansbox-' + itemId) ||
      document.querySelector('article.item-card[data-id="' + itemId + '"]');
    if (!box) return;
    var tas = Array.prototype.slice.call(box.querySelectorAll('.inline-answer-text'));
    var partTAs = tas.filter(function (t) { return t.getAttribute('data-part'); });
    var text = '';
    if (partTAs.length) {
      text = partTAs.map(function (t) {
        var v = readAnswerValue(t).trim();
        return v ? ('(' + t.getAttribute('data-part') + ') ' + v) : '';
      }).filter(Boolean).join('\n');
    } else {
      text = tas[0] ? readAnswerValue(tas[0]).trim() : '';
    }
    var imgs = (state.answerImages[itemId] || []).slice();
    if (!text && !imgs.length) { toast('写点答案，或者上传手写/绘图再提交', 'err'); return; }

    var newIds = imgs.map(function () { return uid(); });
    var writes = imgs.map(function (im, i) {
      return DataStore.put('images', { id: newIds[i], blob: im.blob, type: 'image/jpeg', name: '' });
    });

    Promise.all(writes).then(function () {
      var sub = {
        id: uid(),
        questionId: it.id,
        subject: it.subject,
        questionText: it.question || '',
        answerText: text,
        answerImageIds: newIds,
        studentName: state.me ? state.me.displayName : '我',
        status: 'pending',
        grade: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };
      return DataStore.put('submissions', sub).then(function (saved) {
        sub = saved || sub;
        state.submissions = state.submissions.filter(function (x) { return x.id !== sub.id; }).concat([sub]);
        clearAnswerImages(itemId);
        tas.forEach(function (t) { t.value = ''; });
        if (box.id === 'ansbox-' + itemId) box.classList.add('hidden');
        if (canAutoGrade()) {
          toast('已提交，AI 批改中…', 'ok');
          if (state.tab === 'answers') renderAnswers();
          else if (state.tab === 'items') renderItems();
          gradeNow(sub.id);
        } else {
          toast('已提交，等待批改（去「作答 / 批改」复制或导出发我）', 'ok');
          if (state.tab === 'answers') renderAnswers();
          else if (state.tab === 'items') renderItems();
        }
      });
    }).catch(function (e) {
      toast('提交失败：' + (e && e.message ? e.message : e), 'err');
    });
  }


  function submissionCardHTML(s) {
    var item = s.questionId ? byId(state.items, 'id', s.questionId) : null;
    var qText = s.questionText || (item && item.question) || '';
    var badge = s.status === 'graded'
      ? '<span class="badge st-mastered">已批改</span>'
      : '<span class="badge st-new">待批改</span>';
    var html = '<article class="card item-card" data-id="' + esc(s.id) + '">' +
      '<div class="item-head">' +
        '<span class="badge ' + subjectClass(s.subject) + '">' + esc(s.subject || '其他') + '</span>' +
        badge +
        (state.cloud && s.studentName ? '<span class="badge topic">' + esc(s.studentName) + '</span>' : '') +
        '<span class="grow"></span>' +
        '<button class="link danger" data-action="del-submission" data-id="' + esc(s.id) + '">删除</button>' +
      '</div>' +
      (qText ? '<div class="q-text">' + esc(qText) + '</div>' : '') +
      '<div class="answer-line"><b>我的答案：</b>' + renderMathText(s.answerText) + '</div>' +
      ((s.answerImageIds || []).length ? '<div class="thumbs">' +
        s.answerImageIds.map(function (id) {
          return '<div class="thumb"><img data-img="' + esc(id) + '" data-action="zoom" alt="我的作答图片"></div>';
        }).join('') + '</div>' : '');

    if (s.status === 'graded' && s.grade) {
      var g = s.grade;
      html += '<div class="graded-box">' +
        '<div class="score-row"><span class="score-num">' + esc(g.score) + ' / ' + esc(g.fullMarks) + '</span><span class="muted">得分</span></div>' +
        (g.standardAnswer ? '<div class="mine-line"><b>参考答案：</b>' + renderMathText(g.standardAnswer) + '</div>' : '') +
        ((g.points || []).length ? '<div class="scheme-items">' + g.points.map(function (p) {
          var ok = p.awarded >= p.max;
          return '<div class="scheme-item' + (ok ? '' : ' missed') + '"><span class="flag">' + (ok ? '✓' : '✗') + '</span><span>' +
            renderMathText(p.point) + (p.awarded + '/' + p.max) + (p.comment ? ' —— ' + renderMathText(p.comment) : '') + '</span></div>';
        }).join('') + '</div>' : '') +
        (g.comment ? '<div class="mine-line">📝 ' + renderMathText(g.comment) + '</div>' : '') +
        ((g.causes || []).length ? '<div class="chips">' + g.causes.map(function (c) {
          return '<span class="badge cause">' + esc(causeLabel(c)) + '</span>';
        }).join('') + '</div>' : '') +
        '</div>';
    } else {
      if (canAutoGrade()) {
        html += '<div class="answer-hidden pending-row">⏳ 等待批改 ' +
          '<button class="btn tiny primary" data-action="grade-now" data-id="' + esc(s.id) + '">⚡ 立即批改</button></div>';
      } else {
        html += '<div class="answer-hidden">等待批改：点上方「复制待批改」发我，或「导出批改包」。</div>';
      }
    }
    html += '</article>';
    return html;
  }

  function renderAnswers() {
    var box = $('#answers-list');
    if (!box) return;
    var filter = ($('#a-status') && $('#a-status').value) || '';
    var list = state.submissions.filter(function (s) {
      return !filter || s.status === filter;
    }).sort(function (a, b) { return String(b.createdAt).localeCompare(String(a.createdAt)); });

    if (!list.length) {
      box.innerHTML = '<div class="empty"><h3>还没有作答</h3>' +
        '<p>去「错题本」，在题目卡片上点「✍️ 作答」，写下你的答案再提交。</p></div>';
      return;
    }
    box.innerHTML = list.map(submissionCardHTML).join('');
    hydrateImages(box);
  }

  function deleteSubmission(id) {
    if (!confirm('删除这次作答？')) return;
    state.submissions = state.submissions.filter(function (x) { return x.id !== id; });
    DataStore.del('submissions', id).then(function () { renderAnswers(); });
  }

  function buildPendingSubs(pending) {
    return pending.map(function (s) {
      var it = s.questionId ? byId(state.items, 'id', s.questionId) : null;
      return {
        id: s.id,
        questionId: s.questionId,
        subject: s.subject,
        studentName: s.studentName || '',
        questionText: s.questionText || (it && it.question) || '',
        currentCorrectAnswer: it ? (it.correctAnswer || '') : '',
        currentMarkScheme: it ? (it.markScheme || []) : [],
        imageIds: it ? (it.imageIds || []) : [],
        questionHasImage: !!(it && (it.imageIds || []).length),
        answerText: s.answerText,
        createdAt: s.createdAt
      };
    });
  }

  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text).then(function () { return true; }).catch(function () { return false; });
    }
    try {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      var ok = document.execCommand('copy');
      ta.remove();
      return Promise.resolve(ok);
    } catch (e) {
      return Promise.resolve(false);
    }
  }

  function copyPending() {
    var pending = state.submissions.filter(function (s) { return s.status !== 'graded'; });
    if (!pending.length) { toast('没有待批改的作答，先去「错题本」做几题', 'err'); return; }
    var payload = {
      format: 'cuoti-grading',
      version: 1,
      exportedAt: new Date().toISOString(),
      submissions: buildPendingSubs(pending)
    };
    copyText(JSON.stringify(payload, null, 2)).then(function (ok) {
      if (ok) toast('已复制 ' + pending.length + ' 条待批改，粘贴到聊天框发给 AI 即可', 'ok');
      else toast('复制失败，请改用「导出批改包」', 'err');
    });
  }

  function openPasteGrades() {
    $('#paste-text').value = '';
    showModal('modal-paste');
    setTimeout(function () {
      var ta = $('#paste-text');
      if (ta) ta.focus();
    }, 50);
  }

  function applyPasteGrades() {
    var raw = $('#paste-text').value.trim();
    if (!raw) { toast('先粘贴批改结果', 'err'); return; }
    var data = null;
    try {
      data = JSON.parse(raw);
    } catch (e) {
      var s = raw.indexOf('{');
      var e2 = raw.lastIndexOf('}');
      if (s >= 0 && e2 > s) {
        try { data = JSON.parse(raw.slice(s, e2 + 1)); } catch (e3) { data = null; }
      }
    }
    if (!data) { toast('解析失败：请把 AI 返回的整段 JSON 完整复制过来', 'err'); return; }
    var results = Array.isArray(data) ? data : (data.results || []);
    if (!results.length) { toast('里面没有 results 数组', 'err'); return; }
    applyGrades(results).then(function (applied) {
      hideModal('modal-paste');
      if (applied === 0) toast('没找到对应的作答记录（可能已被删除）', 'err');
    });
  }

  function exportGrading() {
    var pending = state.submissions.filter(function (s) { return s.status !== 'graded'; });
    if (!pending.length) { toast('没有待批改的作答，先去「错题本」做几题', 'err'); return; }

    var subs = buildPendingSubs(pending);

    var payload = { format: 'cuoti-grading', version: 1, exportedAt: new Date().toISOString(), submissions: subs };
    var files = [{ name: 'grading.json', data: new TextEncoder().encode(JSON.stringify(payload, null, 2)) }];
    var imgIds = [];
    subs.forEach(function (s) {
      (s.imageIds || []).forEach(function (id) { if (imgIds.indexOf(id) < 0) imgIds.push(id); });
    });
    var jobs = imgIds.map(function (id) {
      return DataStore.get('images', id).then(function (rec) {
        if (!rec || !rec.blob) return null;
        return rec.blob.arrayBuffer().then(function (buf) {
          return { name: 'images/' + id + '.jpg', data: new Uint8Array(buf) };
        });
      }).catch(function () { return null; });
    });
    Promise.all(jobs).then(function (arr) {
      arr.filter(Boolean).forEach(function (f) { files.push(f); });
      downloadBlob(MiniZip.create(files), '批改包-' + todayISO() + '.zip');
      toast('已导出 ' + subs.length + ' 条待批改作答', 'ok');
    }).catch(function (e) {
      toast('导出失败：' + (e && e.message ? e.message : e), 'err');
    });
  }

  function importGrades(entries) {
    var gEntry = entries.filter(function (e) { return e.name === 'grades.json'; })[0];
    if (!gEntry) throw new Error('批改结果包里找不到 grades.json');
    var data = JSON.parse(new TextDecoder().decode(gEntry.data));
    var results = data.results || [];
    if (!results.length) throw new Error('批改结果为空');
    return applyGrades(results);
  }

  /* 把批改结果应用到作答记录，并把标准答案写回题目 */
  function applyGrades(results) {
    var applied = 0;
    var updates = results.map(function (r) {
      var s = byId(state.submissions, 'id', r.submissionId);
      if (!s) return null;
      applied++;
      s.status = 'graded';
      s.grade = {
        standardAnswer: r.standardAnswer || '',
        score: r.score,
        fullMarks: r.fullMarks,
        comment: r.comment || '',
        causes: r.causes || [],
        points: r.points || []
      };
      s.updatedAt = new Date().toISOString();
      return DataStore.put('submissions', s).then(function () { return s; });
    }).filter(Boolean);

    return Promise.all(updates).then(function () {
      var itemJobs = [];
      results.forEach(function (r) {
        var s = byId(state.submissions, 'id', r.submissionId);
        if (!s || !s.questionId) return;
        var it = byId(state.items, 'id', s.questionId);
        if (!it) return;
        var changed = false;
        if (!it.correctAnswer && r.standardAnswer) { it.correctAnswer = r.standardAnswer; changed = true; }
        if (r.points && r.points.length) {
          it.markScheme = it.markScheme || [];
          r.points.forEach(function (p) {
            if (p.point && !it.markScheme.some(function (m) { return m.point === p.point; })) {
              it.markScheme.push({ point: p.point, missed: false });
              changed = true;
            }
          });
        }
        if (changed) {
          it.updatedAt = new Date().toISOString();
          itemJobs.push(DataStore.put('items', it).catch(function () { /* 非题主无权限，忽略 */ }));
        }
      });
      return Promise.all(itemJobs);
    }).then(function () {
      renderAnswers();
      if (state.tab === 'items') renderItems();
      if (applied > 0) toast('已批改 ' + applied + ' 条，结果已显示在作答卡片里', 'ok');
      return applied;
    });
  }

  // ======================= 收件箱（待转录） =======================
  function inboxCardHTML(e) {
    var subjectOptions = SUBJECTS.map(function (s) {
      return optionHTML(s, s, e.subject === s);
    }).join('');
    var when = String(e.createdAt || '').slice(0, 16).replace('T', ' ');
    return '<article class="card inbox-card" data-id="' + esc(e.id) + '">' +
      '<div class="thumb big" data-action="zoom"><img data-img="' + esc(e.imageId) + '" alt="待转录题目"></div>' +
      '<div class="inbox-meta">' +
        '<select class="select" data-inbox-subject="' + esc(e.id) + '">' + subjectOptions + '</select>' +
        '<span class="muted">' + esc(e.uploader || '未填上传者') + (when ? ' · ' + esc(when) : '') + '</span>' +
      '</div>' +
      '<textarea class="inbox-note" data-inbox-note="' + esc(e.id) + '" rows="2" placeholder="备注（可选）：这题考什么、哪里不懂">' + esc(e.note || '') + '</textarea>' +
      '<div class="inbox-actions"><span class="muted">等待转录</span><span class="grow"></span>' +
        '<button class="link danger" data-action="del-inbox" data-id="' + esc(e.id) + '">删除</button></div>' +
    '</article>';
  }

  function renderInbox() {
    var box = $('#inbox-list');
    if (!box) return;
    if (!state.inbox.length) {
      box.innerHTML = '<div class="empty"><h3>收件箱是空的</h3>' +
        '<p>把同学发来的题目照片放进来（可一次多选，也可以直接把图片拖进这个页面）。<br>' +
        '攒够一批后点「导出待转录包」，发给我转成文字。</p></div>';
      return;
    }
    var list = state.inbox.slice().sort(function (a, b) {
      return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
    });
    box.innerHTML = list.map(inboxCardHTML).join('');
    hydrateImages(box);
  }

  function addInboxFiles(fileList) {
    var files = Array.prototype.slice.call(fileList).filter(function (f) {
      return f && /^image\//.test(f.type || '');
    });
    if (!files.length) return;
    var subject = ($('#inbox-subject') && $('#inbox-subject').value) || '化学';
    var uploader = (($('#inbox-uploader') && $('#inbox-uploader').value) || '').trim();

    Promise.all(files.map(compressImage)).then(function (blobs) {
      return Promise.all(blobs.map(function (blob) {
        var e = {
          id: uid(),
          subject: subject,
          uploader: uploader,
          note: '',
          imageId: uid(),
          createdAt: new Date().toISOString()
        };
        return DataStore.put('images', { id: e.imageId, blob: blob, type: 'image/jpeg', name: '' })
          .then(function () { return DataStore.put('inbox', e); })
          .then(function () { return e; });
      }));
    }).then(function (entries) {
      state.inbox = state.inbox.concat(entries);
      renderInbox();
      toast('已加入收件箱 ' + entries.length + ' 张，共 ' + state.inbox.length + ' 张待转录', 'ok');
    }).catch(function (err) {
      toast('添加失败：' + (err && err.message ? err.message : err), 'err');
    });
  }

  function deleteInboxEntry(id) {
    var e = byId(state.inbox, 'id', id);
    if (!e) return;
    if (!confirm('从收件箱删除这张？')) return;
    state.inbox = state.inbox.filter(function (x) { return x.id !== id; });
    revokeImage(e.imageId);
    Promise.all([DataStore.del('inbox', id), DataStore.del('images', e.imageId)]).then(function () {
      renderInbox();
    });
  }

  function exportInbox() {
    if (!state.inbox.length) {
      toast('收件箱是空的，先添加同学上传的题目图片', 'err');
      return;
    }
    var entries = state.inbox.map(function (e) {
      return {
        id: e.id,
        subject: e.subject,
        uploader: e.uploader || '',
        note: e.note || '',
        image: 'inbox/' + e.id + '.jpg',
        createdAt: e.createdAt
      };
    });
    var payload = { format: 'cuoti-inbox', version: 1, exportedAt: new Date().toISOString(), entries: entries };
    var files = [{ name: 'inbox.json', data: new TextEncoder().encode(JSON.stringify(payload, null, 2)) }];

    var jobs = state.inbox.map(function (e) {
      return DataStore.get('images', e.imageId).then(function (rec) {
        if (!rec || !rec.blob) return null;
        return rec.blob.arrayBuffer().then(function (buf) {
          return { name: 'inbox/' + e.id + '.jpg', data: new Uint8Array(buf) };
        });
      }).catch(function () { return null; });
    });

    Promise.all(jobs).then(function (arr) {
      var ok = arr.filter(function (f) { return !!f; });
      ok.forEach(function (f) { files.push(f); });
      var blob = MiniZip.create(files);
      downloadBlob(blob, '待转录-' + todayISO() + '.zip');
      toast('已导出 ' + ok.length + ' 张待转录图片（发给 AI 转录即可）', 'ok');
    }).catch(function (err) {
      toast('导出失败：' + (err && err.message ? err.message : err), 'err');
    });
  }

  /* 导入转录结果后，清理对应的收件箱条目（保留已入库的错题） */
  function resolveInbox(ids) {
    if (!ids || !ids.length) return Promise.resolve(0);
    var removed = [];
    state.inbox = state.inbox.filter(function (e) {
      if (ids.indexOf(e.id) >= 0) { removed.push(e); return false; }
      return true;
    });
    return Promise.all(removed.map(function (e) {
      revokeImage(e.imageId);
      return DataStore.del('inbox', e.id).then(function () { return DataStore.del('images', e.imageId); });
    })).then(function () {
      renderInbox();
      if (removed.length) toast('收件箱已清理 ' + removed.length + ' 张已转录条目', 'ok');
      return removed.length;
    });
  }

  // ======================= 导入导出 =======================
  function downloadBlob(blob, filename) {
    var a = document.createElement('a');
    var url = URL.createObjectURL(blob);
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(url); a.remove(); }, 1500);
  }

  function libraryPayload() {
    return {
      format: 'cuoti-library',
      version: 1,
      exportedAt: new Date().toISOString(),
      items: state.items,
      topics: state.topics
    };
  }

  function exportJSON() {
    var blob = new Blob([JSON.stringify(libraryPayload(), null, 2)], { type: 'application/json' });
    downloadBlob(blob, '错题站备份-' + todayISO() + '.json');
    toast('已导出 JSON（不含图片）', 'ok');
  }

  function exportZip() {
    var payload = libraryPayload();
    var files = [{ name: 'library.json', data: new TextEncoder().encode(JSON.stringify(payload)) }];
    var ids = [];
    state.items.forEach(function (it) {
      (it.imageIds || []).forEach(function (id) { if (ids.indexOf(id) < 0) ids.push(id); });
    });
    var jobs = ids.map(function (id) {
      return DataStore.get('images', id).then(function (rec) {
        if (!rec || !rec.blob) return null;
        return rec.blob.arrayBuffer().then(function (buf) {
          return { name: 'images/' + id + '.jpg', data: new Uint8Array(buf) };
        });
      }).catch(function () { return null; });
    });
    Promise.all(jobs).then(function (arr) {
      var ok = arr.filter(function (f) { return !!f; });
      ok.forEach(function (f) { files.push(f); });
      var blob = MiniZip.create(files);
      downloadBlob(blob, '错题站题库包-' + todayISO() + '.zip');
      toast('已导出 ' + state.items.length + ' 道错题、' + ok.length + ' 张图片', 'ok');
    }).catch(function (e) {
      toast('导出失败：' + (e && e.message ? e.message : e), 'err');
    });
  }

  function handleImportFile(file) {
    if (!file) return;
    var reader = new FileReader();
    reader.onload = function () {
      try {
        var u8 = new Uint8Array(reader.result);
        if (u8[0] === 0x50 && u8[1] === 0x4B) {
          var entries = MiniZip.read(reader.result);
          if (entries.some(function (e) { return e.name === 'grades.json'; })) {
            importGrades(entries);
          } else {
            importZip(reader.result);
          }
        } else {
          importLibrary(JSON.parse(new TextDecoder().decode(u8)));
        }
      } catch (e) {
        console.error(e);
        toast('导入失败：' + (e && e.message ? e.message : e), 'err');
      }
    };
    reader.onerror = function () { toast('读取文件失败', 'err'); };
    reader.readAsArrayBuffer(file);
  }

  function importZip(buffer) {
    var entries = MiniZip.read(buffer);
    var libEntry = null;
    var resolved = null;
    var images = [];
    entries.forEach(function (e) {
      if (e.name === 'library.json') libEntry = e;
      else if (e.name === 'inbox-resolved.json') {
        try { resolved = JSON.parse(new TextDecoder().decode(e.data)); } catch (err) { resolved = null; }
      } else if (/^images\//.test(e.name)) images.push(e);
    });
    if (!libEntry) throw new Error('题库包里找不到 library.json');
    var lib = JSON.parse(new TextDecoder().decode(libEntry.data));
    var puts = images.map(function (e) {
      var id = e.name.replace(/^images\//, '').replace(/\.[^.]+$/, '');
      return DataStore.put('images', { id: id, blob: new Blob([e.data], { type: 'image/jpeg' }), type: 'image/jpeg', name: '' });
    });
    Promise.all(puts).then(function () {
      return importLibrary(lib, images.length);
    }).then(function () {
      if (resolved && resolved.resolved && resolved.resolved.length) {
        return resolveInbox(resolved.resolved);
      }
    }).catch(function (e) {
      toast('导入失败：' + (e && e.message ? e.message : e), 'err');
    });
  }

  function importLibrary(lib, imageCount) {
    if (!lib || lib.format !== 'cuoti-library' || !Array.isArray(lib.items)) {
      throw new Error('不是错题站导出的题库文件');
    }
    var topicMap = {};
    state.topics.forEach(function (t) { topicMap[t.id] = t; });
    (lib.topics || []).forEach(function (t) { topicMap[t.id] = t; });
    state.topics = Object.keys(topicMap).map(function (k) { return topicMap[k]; });

    var itemMap = {};
    state.items.forEach(function (it) { itemMap[it.id] = it; });
    (lib.items || []).forEach(function (it) {
      if (!it || !it.id) return;
      if (!it.review) it.review = { due: todayISO(), interval: 0, ease: 2.5, reps: 0 };
      if (!it.imageIds) it.imageIds = [];
      itemMap[it.id] = it;
    });
    state.items = Object.keys(itemMap).map(function (k) { return itemMap[k]; });

    return Promise.all([
      DataStore.putMany('items', state.items),
      DataStore.putMany('topics', state.topics),
      DataStore.put('meta', { key: 'seeded', value: true })
    ]).then(function () {
      rebuildFilters();
      renderCurrent();
      refreshReviewCounts();
      toast('导入完成：' + (lib.items || []).length + ' 道错题' + (imageCount ? '、' + imageCount + ' 张图片' : ''), 'ok');
    });
  }

  function clearAll() {
    if (!confirm('确定要清空全部数据吗？此操作不可恢复，建议先导出题库包备份。')) return;
    if (!confirm('再确认一次：删除本机全部错题、知识点和图片？')) return;
    DataStore.clearAll().then(function () {
      Object.keys(state.imageUrls).forEach(function (id) { URL.revokeObjectURL(state.imageUrls[id]); });
      state.imageUrls = {};
      state.items = [];
      state.topics = [];
      state.inbox = [];
      state.review = { queue: [], idx: 0, revealed: false, done: 0, again: 0 };
      rebuildFilters();
      renderCurrent();
      refreshReviewCounts();
      toast('已清空', 'ok');
    }).catch(function (e) {
      toast('清空失败：' + (e && e.message ? e.message : e), 'err');
    });
  }

  // ======================= 事件 =======================
  function bindEvents() {
    document.addEventListener('click', function (e) {
      var el = e.target.closest ? e.target.closest('[data-action]') : null;
      if (!el) return;
      var action = el.getAttribute('data-action');
      var id = el.getAttribute('data-id');

      if (action === 'browse-home') { showTab('home'); return; }
      if (action === 'phys-back-outline') { state.browse.stage = 'outline'; renderBrowse(); window.scrollTo(0, 0); return; }
      if (action === 'phys-open') {
        state.browse = { subject: curSubject(), stage: 'list', theme: el.getAttribute('data-theme') || '', sub: el.getAttribute('data-sub') || '', fType: '', fLevel: '', fDone: '' };
        renderBrowse(); window.scrollTo(0, 0); return;
      }
      if (action === 'phys-filter') {
        if (state.browse) { state.browse[el.getAttribute('data-kind')] = el.getAttribute('data-val') || ''; }
        renderBrowse(); return;
      }
      if (action === 'phys-q') {
        state.browse.stage = 'detail';
        state.browse.qid = id;
        state.browse.qno = el.getAttribute('data-qno') || '';
        state.browse.rTab = '';
        renderBrowse(); window.scrollTo(0, 0); return;
      }
      if (action === 'phys-back-list') { state.browse.stage = 'list'; renderBrowse(); return; }
      if (action === 'phys-tab') {
        var __rt = el.getAttribute('data-tab');
        var __qid = el.getAttribute('data-id') || (state.browse && state.browse.qid) || '';
        state.physOpen = state.physOpen || {};
        state.physOpen[__qid] = (state.physOpen[__qid] === __rt) ? '' : __rt;
        renderBrowse(); return;
      }
      if (action === 'phys-choose') {
        var __cid = el.getAttribute('data-id') || state.browse.qid;
        var __ckey = el.getAttribute('data-key');
        state.physChosen = state.physChosen || {};
        state.physChosen[__cid] = __ckey;
        renderBrowse();
        var __cit = byId(state.items || [], 'id', __cid);
        if (__cit && !__cit.answer) resolveMcqAnswer(__cid);
        return;
      }
      if (action === 'phys-submit') { physSubmit(el.getAttribute('data-id') || state.browse.qid); return; }
      if (action === 'phys-answer-open') { openPhysAnswerModal(el.getAttribute('data-id') || state.browse.qid, el.getAttribute('data-qno')); return; }
      if (action === 'phys-ms-open') { openPhysAnswerModal(el.getAttribute('data-id') || state.browse.qid, el.getAttribute('data-qno'), 'ms'); return; }
      if (action === 'phys-answer-close') { closePhysAnswerModal(); return; }
      if (action === 'phys-formula') { var __bid = el.getAttribute('data-id'), __bpart = el.getAttribute('data-part') || 'main'; var __blank = document.querySelector('.bw-blank[data-item="' + __bid + '"][data-part="' + __bpart + '"]'); if (__blank) physInsertFormula(__blank); return; }
      if (action === 'toggle-user-menu') { var __m = $('#user-menu'); if (__m) __m.classList.toggle('hidden'); return; }
      if (action === 'tab') { showTab(el.getAttribute('data-tab')); return; }
      if (action === 'home-toggle') {
        var gid = el.getAttribute('data-group');
        state.homeOpen = state.homeOpen || {};
        state.homeOpen[gid] = !state.homeOpen[gid];
        renderHome();
        return;
      }
      if (action === 'home-all') { state.filters.subject = ''; showTab('items'); rebuildFilters(); renderItems(); return; }
      if (action === 'home-subject') {
        var __subj = el.getAttribute('data-subject') || '';
        if (SUBJ_OUTLINES[__subj]) { state.browse = { subject: __subj, stage: 'outline' }; showTab('browse'); return; }
        state.filters.subject = __subj;
        showTab('items');
        rebuildFilters();
        renderItems();
        return;
      }
      if (action === 'clear-filters') { clearFilters(); return; }
      if (action === 'new-item') { openEditor(null); return; }
      if (action === 'edit-item') { openEditor(id); return; }
      if (action === 'delete-item') { deleteItem(id); return; }
      if (action === 'edit-mtoken') {
        var rawTok = decodeURIComponent(el.getAttribute('data-raw') || '');
        var hostTa = el.closest('.q-part') ? el.closest('.q-part').querySelector('textarea') : null;
        openMathTokenEditor(rawTok, hostTa);
        return;
      }
      if (action === 'close-math-token') { closeModal('modal-math-token'); return; }
      if (action === 'save-math-token') { saveMathToken(); return; }
      if (action === 'close-pick') { closeModal('modal-pick'); state.pick = null; return; }
      if (action === 'pick-import') { importPickedQuestions(); return; }
      if (action === 'pick-all') { $$('#pick-list input[data-pick-i]').forEach(function (b) { b.checked = true; }); var pi = $('#pick-nums'); if (pi) pi.value = ''; return; }
      if (action === 'pick-none') { $$('#pick-list input[data-pick-i]').forEach(function (b) { b.checked = false; }); return; }
      if (action === 'toggle-page-image') {
        var imgBox = document.getElementById('pimg-' + id);
        if (imgBox) {
          imgBox.classList.toggle('hidden');
          el.textContent = imgBox.classList.contains('hidden') ? '🖼 查看原图' : '🖼 收起原图';
        }
        return;
      }
      if (action === 'admin-users-refresh') { renderAdminUsers(); return; }
      if (action === 'admin-user-rename') {
        var oldName = el.getAttribute('data-name') || '';
        var newName = prompt('新的显示名（1-30 字）：', oldName);
        if (newName == null) return;
        newName = newName.trim();
        if (!newName) { toast('名字不能为空', 'err'); return; }
        Cloud.updateUser(id, { displayName: newName }).then(function () { renderAdminUsers(); toast('已改名', 'ok'); }).catch(function (e) { toast('失败：' + (e && e.message ? e.message : e), 'err'); });
        return;
      }
      if (action === 'admin-user-rename-login') {
        var oldUser = el.getAttribute('data-username') || '';
        var newUser = prompt('新的登录名（3-20 位字母/数字/下划线）：', oldUser);
        if (newUser == null) return;
        newUser = newUser.trim();
        if (!newUser) return;
        Cloud.updateUser(id, { username: newUser }).then(function () { renderAdminUsers(); toast('登录名已修改', 'ok'); }).catch(function (e) { toast('失败：' + (e && e.message ? e.message : e), 'err'); });
        return;
      }
      if (action === 'admin-user-role') {
        Cloud.updateUser(id, { role: el.getAttribute('data-role') }).then(function () { renderAdminUsers(); toast('已更新角色', 'ok'); }).catch(function (e) { toast('失败：' + (e && e.message ? e.message : e), 'err'); });
        return;
      }
      if (action === 'admin-user-ban') {
        var isBan = el.getAttribute('data-ban') === '1';
        if (isBan && !confirm('封号会同时封掉该账号的设备指纹，同设备无法再注册/登录。确定？')) return;
        Cloud.updateUser(id, isBan ? { ban: true } : { unban: true }).then(function (res) {
          renderAdminUsers(); renderBannedDevices();
          if (!isBan) { toast('已解封', 'ok'); return; }
          var bc = res && res.bannedDevices;
          var dc = res && res.deviceCount;
          if (bc) toast('已封号，并封禁 ' + bc + ' 台设备', 'ok');
          else if (!dc) toast('已封号；该账号还没记录过设备（等它再访问一次网站后再封，或手动填设备码）', 'err');
          else toast('已封号（设备之前已封）', 'ok');
        }).catch(function (e) { toast('失败：' + (e && e.message ? e.message : e), 'err'); });
        return;
      }
      if (action === 'ban-device-manual') {
        var dv = ($('#ban-device-input') || {}).value;
        dv = (dv || '').trim();
        if (!dv) { toast('请输入设备码', 'err'); return; }
        req && null;
        Cloud.listBannedDevices().then(function () { return null; });
        fetch('/api/banned-devices', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-Cuoti-Path': '/api/banned-devices' }, body: JSON.stringify({ deviceId: dv }) })
          .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
          .then(function () { if ($('#ban-device-input')) $('#ban-device-input').value = ''; renderBannedDevices(); toast('设备已封禁', 'ok'); })
          .catch(function (e) { toast('失败：' + (e && e.message ? e.message : e), 'err'); });
        return;
      }
      if (action === 'banned-refresh') { renderBannedDevices(); return; }
      if (action === 'unban-device') {
        var dev = el.getAttribute('data-device');
        Cloud.unbanDevice(dev).then(function () { renderBannedDevices(); toast('设备已解封', 'ok'); }).catch(function (e) { toast('失败：' + (e && e.message ? e.message : e), 'err'); });
        return;
      }
      if (action === 'admin-user-toggle') {
        Cloud.updateUser(id, { disabled: el.getAttribute('data-disabled') === '1' }).then(function () { renderAdminUsers(); toast('已更新状态', 'ok'); }).catch(function (e) { toast('失败：' + (e && e.message ? e.message : e), 'err'); });
        return;
      }
      if (action === 'toggle-card') {
        state.expanded = state.expanded || {};
        var cardEl = el.closest('article.item-card');
        var willExpand = !state.expanded[id];
        state.expanded[id] = willExpand;
        if (cardEl) cardEl.classList.toggle('collapsed', !willExpand);
        el.textContent = willExpand ? '▾ 收起' : '▸ 展开';
        return;
      }
      if (action === 'toggle-mastered') { toggleMastered(id); return; }
      if (action === 'open-formula') {
        if (!insertFieldInPart(id, el.getAttribute('data-part') || null)) {
          toast('先点「作答」打开答题框，再插入公式', 'err');
        }
        return;
      }
      if (action === 'part-formula') {
        if (insertFieldInPart(id, el.getAttribute('data-part'))) { toast('已插入公式框，用底部符号栏输入', 'ok'); }
        return;
      }
      if (action === 'part-solve') { solvePart(id, el.getAttribute('data-part'), true); return; }
      if (action === 'part-answer') { solvePart(id, el.getAttribute('data-part'), false); return; }
      if (action === 'close-formula') { hideModal('modal-formula'); return; }
      if (action === 'insert-formula') { insertFormulaToAnswer(); return; }
      if (action === 'close-editor') { hideModal('modal-editor'); state.editing = null; return; }
      if (action === 'save-item') { saveItem(); return; }
      if (action === 'add-ms') { $('#e-ms').insertAdjacentHTML('beforeend', msRowHTML('', false)); return; }
      if (action === 'toggle-answer-fields') {
        var blk = $('#e-answer-block');
        var tg = $('#e-answer-toggle');
        if (!blk) return;
        blk.classList.toggle('hidden');
        if (tg) tg.textContent = blk.classList.contains('hidden') ? '▸ 已有答案？展开填写（可留空）' : '▾ 收起答案区';
        return;
      }
      if (action === 'del-ms') {
        var row = el.parentNode;
        if ($$('.ms-row', $('#e-ms')).length > 1) row.remove();
        else { $('.ms-text', row).value = ''; }
        return;
      }
      if (action === 'toggle-cause') { el.classList.toggle('on'); return; }
      if (action === 'rm-image') { removeEditorImage(parseInt(el.getAttribute('data-idx'), 10)); return; }
      if (action === 'reveal-card') {
        var target = document.getElementById(el.getAttribute('data-target'));
        if (!target) return;
        var nowHidden = target.classList.toggle('hidden');
        el.textContent = nowHidden ? '👀 查看答案' : '🙈 收起答案';
        if (!nowHidden) ensureAnswer(el.getAttribute('data-item'));
        return;
      }
      if (action === 'zoom') {
        var img = el.tagName === 'IMG' ? el : el.querySelector('img');
        if (img && img.src) { $('#modal-image-src').src = img.src; showModal('modal-image'); }
        return;
      }
      if (action === 'close-image') { hideModal('modal-image'); return; }
      if (action === 'new-topic') { openTopicEditor(null); return; }
      if (action === 'edit-topic') { openTopicEditor(id); return; }
      if (action === 'delete-topic') { deleteTopic(id); return; }
      if (action === 'close-topic') { hideModal('modal-topic'); state.editingTopic = null; return; }
      if (action === 'save-topic') { saveTopic(); return; }
      if (action === 'filter-topic') {
        var tid = el.getAttribute('data-topic');
        state.filters.topic = tid;
        rebuildFilters();
        $('#f-topic').value = tid;
        if (state.tab !== 'items') showTab('items'); else renderCurrent();
        return;
      }
      if (action === 'print') { window.print(); return; }
      if (action === 'start-review') { startReview(); return; }
      if (action === 'reveal') { state.review.revealed = true; renderReviewStage(); return; }
      if (action === 'rate') { rate(el.getAttribute('data-rate')); return; }
      if (action === 'grade-now') { gradeNow(id); return; }
      if (action === 'rm-answer-image') {
        var aid = el.getAttribute('data-id');
        var aidx = parseInt(el.getAttribute('data-idx'), 10);
        var aimg = (state.answerImages[aid] || [])[aidx];
        if (aimg && aimg.url && aimg.url.indexOf('blob:') === 0) URL.revokeObjectURL(aimg.url);
        if (state.answerImages[aid]) state.answerImages[aid].splice(aidx, 1);
        renderAnswerThumbs(aid);
        return;
      }
      if (action === 'tag-item') { tagItem(id); return; }
      if (action === 'clean-image') { cleanItemImages(id); return; }
      if (action === 'redraw-image') { redrawItemImage(id); return; }
      if (action === 'recrop-item') {
        var rIt = byId(state.items, 'id', id);
        if (!rIt) return;
        var srcId = ((rIt.ocrImageIds || [])[0] || (rIt.prevImageIds || [])[0] || (rIt.imageIds || [])[0]);
        if (!srcId) { toast('找不到原始照片，无法重裁', 'err'); return; }
        toast('正在按新规则重新裁剪图形…', 'ok');
        Cloud.detectFigure(rIt.id, srcId, rIt.question || '').then(function (res) {
          if (!res || !res.found || !res.box || res.box.w < 0.02 || res.box.h < 0.02) {
            // 没找到真图 → 清掉错误图片，保留原始照片备份
            rIt.prevImageIds = (rIt.imageIds || []).slice();
            rIt.imageIds = [];
            rIt.updatedAt = new Date().toISOString();
            return DataStore.put('items', rIt).then(function () {
              return bootData();
            }).then(function () { renderCurrent(); toast('没找到真正的图形，已移除错误图片', 'ok'); });
          }
          return cropImageId(srcId, res.box).then(function (newId) {
            if (!newId) throw new Error('裁剪失败');
            rIt.prevImageIds = (rIt.imageIds || []).concat([srcId]);
            rIt.imageIds = [newId];
            rIt.updatedAt = new Date().toISOString();
            return DataStore.put('items', rIt).then(function () { return bootData(); }).then(function () {
              renderCurrent();
              toast('已重新裁剪图形', 'ok');
            });
          });
        }).catch(function (e) { toast('重裁失败：' + (e && e.message ? e.message : e), 'err'); });
        return;
      }
      if (action === 'crop-figure') { autoCropFigure(id); return; }
      if (action === 'restore-image') { restoreImage(id); return; }
      if (action === 'toggle-group') { state.groupMode = !state.groupMode; renderItems(); return; }
      if (action === 'transcribe-item') { transcribeItem(id); return; }
      if (action === 'copy-question') { copyItemQuestion(id); return; }
      if (action === 'remove-images') { removeItemImages(id); return; }
      if (action === 'toggle-thumbs') {
        var thumbBox = document.getElementById(el.getAttribute('data-target'));
        if (!thumbBox) return;
        var nowHidden = thumbBox.classList.toggle('hidden');
        el.textContent = nowHidden ? '🖼 查看原图' : '🙈 隐藏原图';
        return;
      }
      if (action === 'reprocess-all') { reprocessAll(); return; }
      if (action === 'classify-all') { classifyAllItems(); return; }
      if (action === 'save-grade-config') {
        var cfg = {
          base: ($('#cfg-base') && $('#cfg-base').value.trim()) || '',
          model: ($('#cfg-model') && $('#cfg-model').value.trim()) || ''
        };
        var k = ($('#cfg-key') && $('#cfg-key').value.trim()) || '';
        if (k) cfg.key = k;
        Cloud.saveConfig(cfg).then(function (res) {
          if (Cloud.health) Cloud.health.autoGrade = !!res.autoGrade;
          toast(res.autoGrade ? '已保存，实时批改已开启' : '已保存（还没有 Key，实时批改未开启）', 'ok');
          $('#cfg-key').value = '';
          loadGradeConfig();
        }).catch(function (e) { toast('保存失败：' + (e && e.message ? e.message : e), 'err'); });
        return;
      }
      if (action === 'copy-pending') { copyPending(); return; }
      if (action === 'paste-grades') { openPasteGrades(); return; }
      if (action === 'close-paste') { hideModal('modal-paste'); return; }
      if (action === 'apply-paste') { applyPasteGrades(); return; }
      if (action === 'export-grading') { exportGrading(); return; }
      if (action === 'import-grades') { $('#grades-file').click(); return; }
      if (action === 'answer-item') { generateAnswer(id); return; }
      if (action === 'toggle-answer-box') { toggleAnswerBox(id); return; }
      if (action === 'cancel-inline-answer') { cancelAnswerBox(id); return; }
      if (action === 'submit-inline-answer') { submitInlineAnswer(id); return; }
      if (action === 'del-submission') { deleteSubmission(id); return; }
      if (action === 'export-zip') { exportZip(); return; }
      if (action === 'export-json') { exportJSON(); return; }
      if (action === 'export-inbox') { exportInbox(); return; }
      if (action === 'del-inbox') { deleteInboxEntry(id); return; }
      if (action === 'import') { $('#import-file').click(); return; }
      if (action === 'seed') {
        applySeed(false).then(function () {
          rebuildFilters();
          renderCurrent();
          refreshReviewCounts();
        }).catch(function (err) { toast('载入失败：' + err.message, 'err'); });
        return;
      }
      if (action === 'clear-all') { clearAll(); return; }
      if (action === 'refresh') {
        // 先确保设备指纹已生成（老用户也要上报机器码）
  if (typeof Cloud !== 'undefined' && Cloud.getDeviceId) {
    try { Cloud.getDeviceId(); } catch (e) {}
  }
  bootData().then(function () {
    startAutoSync();
          rebuildFilters();
          renderCurrent();
          toast('已刷新', 'ok');
        });
        return;
      }
      if (action === 'logout') {
        if (!confirm('退出登录？')) return;
        Cloud.logout().then(function () { location.href = 'login.html'; });
        return;
      }
    });

    // 答案公式预览：输入时实时刷新；点公式片段可编辑
    document.addEventListener('input', function (e) {
      var t = e.target;
      if (!t) return;
      if (t.classList && t.classList.contains('rich-answer')) { /* 富文本框内部处理 */ }
      if (t.tagName === 'TEXTAREA' && t.classList && t.classList.contains('inline-answer-text')) refreshAnswerPreview(t);
      if (t && t.tagName === 'MATH-FIELD') return;
      if (t && t.classList && t.classList.contains('mathfield')) {
        updateMathFieldRender(t);
        return;
      }
      if (t && t.classList && t.classList.contains('mf-input')) {
        var fld0 = t.closest('.mathfield');
        if (fld0) updateMathFieldRender(fld0);
        return;
      }
      if (t.classList && t.classList.contains('mwi')) {
        var box = t.closest('.answer-preview');
        var ta2 = box && box.parentNode ? box.parentNode.querySelector('textarea') : null;
        if (box && ta2) ta2.value = serializeMathPreview(box);
      }
      if (t.id === 'mtoken-input') {
        var prev = $('#mtoken-preview');
        if (prev) { try { prev.innerHTML = safeMathHTML(t.value); } catch (err) {} }
      }
    });

    // 答题框里输入 x^2 / x_2 / a/b 后按空格 → 立刻变成公式
    document.addEventListener('keydown', function (e) {
      if (e.key !== ' ' || e.isComposing) return;
      var t = e.target;
      if (!t || !t.classList) return;
      if (t && t.tagName === 'MATH-FIELD') return;
      if (t && t.classList && t.classList.contains('mathfield')) {
        if (fieldConvertBeforeSpace(t)) e.preventDefault();
        return;
      }
      if (t && t.classList && t.classList.contains('mf-input')) return;
      if (t.classList && t.classList.contains('mathfield')) {
        if (fieldConvertBeforeSpace(t)) e.preventDefault();
        return;
      }
      if (t.classList.contains('rich-answer')) {
        if (richConvertBeforeSpace(t)) e.preventDefault();
        return;
      }
      if (!t.classList.contains('inline-answer-text')) return;
      if (convertBeforeSpace(t)) {
        e.preventDefault();
        refreshAnswerPreview(t);
      }
    });

    // 空公式框按退格 → 删掉整个框
    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Backspace') return;
      var t = e.target;
      if (!t) return;
      if (t.classList && t.classList.contains('mf-input')) {
        if (!(t.value || '').trim()) {
          var fldB = t.closest('.mathfield');
          var richB = t.closest('.rich-answer');
          e.preventDefault();
          if (fldB && fldB.parentNode) fldB.parentNode.removeChild(fldB);
          if (richB) richB.focus();
        }
        return;
      }
      if (t.tagName === 'MATH-FIELD') {
        var mfv = '';
        try { mfv = t.value || ''; } catch (e) {}
        if (!String(mfv).trim()) {
          e.preventDefault();
          var richM = t.closest('.rich-answer');
          if (t.parentNode) t.parentNode.removeChild(t);
          if (richM) richM.focus();
        }
        return;
      }
      if (!t.classList || !t.classList.contains('mathfield')) return;
      var fld = t;
      if ((t.textContent || '').trim() === '') {
        e.preventDefault();
        var rich = t.closest('.rich-answer');
        if (t.parentNode) t.parentNode.removeChild(t);
        if (rich) rich.focus();
      }
    });

    // 公式框获得焦点 → 显示底部符号栏
    document.addEventListener('focusin', function (e) {
      var t = e.target;
      if (!t || !t.nodeType) return;
      if (t.tagName === 'MATH-FIELD') { state.lastMathField = t; showFormulaDock(); return; }
      if (t.classList && t.classList.contains('mathfield')) { state.lastMathField = t; showFormulaDock(); }
      if (t.classList && t.classList.contains('mf-src')) showFormulaDock();
      var fld = t.closest ? t.closest('.mathfield') : null;
      if (fld) state.lastMathField = fld;
    });
    document.addEventListener('mousedown', function (e) {
      var t = e.target;
      if (t && t.closest && t.closest('#formula-dock')) e.preventDefault();
    });
    document.addEventListener('click', function (e) {
      var t = e.target;
      if (!t || !t.closest) return;
      var catBtn = t.closest('[data-dock-cat]');
      if (catBtn) { DOCK_ACTIVE = catBtn.getAttribute('data-dock-cat'); renderFormulaDock(); return; }
      var closeBtn = t.closest('[data-dock-close]');
      if (closeBtn) { hideFormulaDock(); return; }
      var tplBtn = t.closest('[data-dock-tex]');
      if (tplBtn) {
        var fldT = activeMathField();
        var texT = decodeURIComponent(tplBtn.getAttribute('data-dock-tex') || '');
        if (texT) {
          texT = texT.replace(/\{\}/g, '{\\placeholder{}}');
          texT = texT.replace(/&(\s*)&/g, '&{\\placeholder{}}$1&');
          texT = texT.replace(/&(\s*)\\\\/g, '&{\\placeholder{}}$1\\\\');
        }
        if (fldT && texT) insertLatexIntoField(fldT, texT);
        return;
      }
      var keyBtn = t.closest('[data-dock-key]');
      if (keyBtn) {
        var field = activeMathField();
        if (field) dockInsertText(field, keyBtn.getAttribute('data-dock-key'));
        return;
      }
      var structBtn = t.closest('[data-dock-struct]');
      if (structBtn) {
        var field2 = activeMathField();
        if (field2) dockInsertStruct(field2, structBtn.getAttribute('data-dock-struct'));
        return;
      }
      if (t.closest('#formula-dock')) return;
      if (t.closest('.mathfield')) return;
      if (t.closest('[data-action="part-formula"]')) return;
      if (t.closest('[data-action="open-formula"]')) return;
      hideFormulaDock();
    });

    // 公式框失焦后按数学字体重排
    document.addEventListener('focusout', function (e) {
      var t = e.target;
      if (t && t.tagName === 'MATH-FIELD') return;
      if (t && t.classList && t.classList.contains('mathfield')) {
        updateMathFieldRender(t);
        return;
      }
      if (t && t.classList && t.classList.contains('mf-input')) {
        var fld = t.closest('.mathfield');
        if (fld) {
          setTimeout(function () {
            if (document.activeElement && fld.contains(document.activeElement)) return;
            leaveMathEditing(fld);
          }, 120);
        }
        return;
      }
      if (t && t.classList && t.classList.contains('mathfield')) {
        setTimeout(function () { restyleMathField(t); }, 50);
      }
    });

    // 点公式框 → 进入编辑态（显示输入框并聚焦）
    document.addEventListener('click', function (e) {
      var t = e.target;
      if (!t || !t.closest) return;
      if (t.closest('.mf-choices') || t.closest('.mf-input')) return;
      var field = t.closest('.mathfield');
      if (!field) return;
      enterMathEditing(field);
    });

    // 点富文本里的公式块 → 修改
    document.addEventListener('click', function (e) {
      var chip = e.target && e.target.closest ? e.target.closest('.mathchip') : null;
      if (!chip) return;
      var tex = chip.getAttribute('data-tex') || '';
      state.mtokenCtx = { chip: chip, raw: tex };
      var input = $('#mtoken-input');
      if (input) input.value = tex;
      var prev = $('#mtoken-preview');
      if (prev) { try { prev.innerHTML = safeMathHTML('$' + tex + '$'); } catch (err) {} }
      showModal('modal-math-token');
      if (input) setTimeout(function () { input.focus(); input.select(); }, 60);
    });

    // 公式格子失焦后重新渲染（保持格式一致）
    document.addEventListener('focusout', function (e) {
      var t = e.target;
      if (t && t.classList && t.classList.contains('mwi')) {
        var box = t.closest('.answer-preview');
        var ta2 = box && box.parentNode ? box.parentNode.querySelector('textarea') : null;
        if (box && ta2) setTimeout(function () { ta2.value = serializeMathPreview(box); refreshAnswerPreview(ta2); }, 120);
      }
    });

    // 筛选
    $('#f-search').addEventListener('input', function (e) {
      state.filters.q = e.target.value;
      renderItems();
    });
    $('#f-subject').addEventListener('change', function (e) { state.filters.subject = e.target.value; renderItems(); });
    $('#f-topic').addEventListener('change', function (e) { state.filters.topic = e.target.value; renderItems(); });
    $('#f-cause').addEventListener('change', function (e) { state.filters.cause = e.target.value; renderItems(); });
    $('#f-status').addEventListener('change', function (e) { state.filters.status = e.target.value; renderItems(); });
    $('#topic-search').addEventListener('input', renderTopics);
    $('#s-subject').addEventListener('change', renderScheme);
    $('#s-missed').addEventListener('change', renderScheme);
    $('#a-status').addEventListener('change', renderAnswers);
    $('#grades-file').addEventListener('change', function (e) {
      var f = e.target.files && e.target.files[0];
      e.target.value = '';
      handleImportFile(f);
    });

    // 收件箱
    $('#inbox-file').addEventListener('change', function (e) {
      addInboxFiles(e.target.files);
      e.target.value = '';
    });
    document.addEventListener('change', function (e) {
      var t = e.target;
      if (!t || !t.classList) return;
      if (t.id === 'e-doc-file') { var __df = t.files[0]; t.value = ''; if (__df) handleDocUpload(__df); return; }
      if (t.classList.contains('part-file')) {
        addPartImages(t.getAttribute('data-id'), t.getAttribute('data-part'), t.files);
        t.value = '';
        return;
      }
      if (t.classList.contains('part-file')) {
        addPartImages(t.getAttribute('data-id'), t.getAttribute('data-part'), t.files);
        t.value = '';
        return;
      }
      if (t.classList.contains('answer-file')) {
        addAnswerImages(t.getAttribute('data-id'), t.files);
        t.value = '';
        return;
      }
      if (t.classList.contains('inbox-note')) {
        var entry2 = byId(state.inbox, 'id', t.getAttribute('data-inbox-note'));
        if (entry2) { entry2.note = t.value; DataStore.put('inbox', entry2); }
        return;
      }
      var sid = t.getAttribute('data-inbox-subject');
      if (sid) {
        var entry = byId(state.inbox, 'id', sid);
        if (entry) { entry.subject = t.value; DataStore.put('inbox', entry); }
      }
    });

    // 公式编辑器：分页键盘 + 实时预览
    document.addEventListener('click', function (e) {
      if (!e.target || !e.target.closest) return;
      if (!e.target.closest('#modal-formula')) return;

      var tabBtn = e.target.closest('[data-fqtab]');
      if (tabBtn) {
        e.preventDefault();
        state.fqTab = tabBtn.getAttribute('data-fqtab');
        fqRenderTabs(state.fqTab);
        fqRenderPad(state.fqTab);
        return;
      }

      var act = e.target.closest('[data-fqact]');
      if (act) {
        e.preventDefault();
        var ta0 = $('#formula-input');
        if (!ta0) return;
        var op = act.getAttribute('data-fqact');
        if (op === 'undo') {
          if (state.fqHistory && state.fqHistory.length) {
            ta0.value = state.fqHistory.pop();
            renderFormulaPreview();
          }
        } else if (op === 'backspace') {
          var st = ta0.selectionStart || 0;
          if (st > 0) {
            fqPushHistory();
            ta0.value = ta0.value.slice(0, st - 1) + ta0.value.slice(ta0.selectionEnd || st);
            try { ta0.setSelectionRange(st - 1, st - 1); } catch (err) {}
            renderFormulaPreview();
          }
        } else if (op === 'clear') {
          fqPushHistory();
          ta0.value = '';
          renderFormulaPreview();
        }
        return;
      }

      var key = e.target.closest('[data-fq]');
      if (key) {
        e.preventDefault();
        var ta = $('#formula-input');
        if (!ta) return;
        fqPushHistory();
        insertAtCursor(ta, key.getAttribute('data-fq') || '');
        renderFormulaPreview();
      }
    });
    var fin = $('#formula-input');
    if (fin) fin.addEventListener('input', renderFormulaPreview);
    (function () {
      var panel = $('#panel-inbox');
      if (!panel) return;
      ['dragenter', 'dragover'].forEach(function (ev) {
        panel.addEventListener(ev, function (e) { e.preventDefault(); panel.classList.add('drop-hot'); });
      });
      ['dragleave', 'drop'].forEach(function (ev) {
        panel.addEventListener(ev, function (e) { e.preventDefault(); panel.classList.remove('drop-hot'); });
      });
      panel.addEventListener('drop', function (e) {
        if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) {
          addInboxFiles(e.dataTransfer.files);
        }
      });
    })();

    // 编辑器
    $('#e-file').addEventListener('change', function (e) {
      addImageFiles(e.target.files);
      e.target.value = '';
    });
    document.addEventListener('paste', function (e) {
      if (!state.editing || $('#modal-editor').classList.contains('hidden')) return;
      var items = e.clipboardData && e.clipboardData.items;
      if (!items) return;
      var files = [];
      for (var i = 0; i < items.length; i++) {
        if (items[i].type && items[i].type.indexOf('image/') === 0) {
          var f = items[i].getAsFile();
          if (f) files.push(f);
        }
      }
      if (files.length) { e.preventDefault(); addImageFiles(files); }
    });

    // 导入
    $('#import-file').addEventListener('change', function (e) {
      var f = e.target.files && e.target.files[0];
      e.target.value = '';
      handleImportFile(f);
    });

    // ESC 关闭弹窗
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        ['modal-editor', 'modal-topic', 'modal-image'].forEach(function (m) {
          if (!$('#' + m).classList.contains('hidden')) hideModal(m);
        });
      }
    });
  }

  // ======================= 启动 =======================
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
