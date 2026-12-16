/* ============================================================================
 * slide-audit · engine.js
 * 注入到页面内的几何审计引擎。由 slide-audit.mjs 读入并以字符串 eval。
 * 画布约定：质量档 1280×768（）；快速瘦壳仍可能 1280×720。
 * ========================================================================== */
(function () {
 'use strict';

 const DEFAULTS = {
 minOverlapDim: 3,
 occludeRatio: 0.35,
 minFontSize: 18,
 minContrast: 3.0,
 overflowTol: 1.5,
 tol: 1.5,
 sampleStep: 12,
 includeShell: false,
 };

 const RULE_TITLE = {
 TEXT_OVERFLOW: '文字溢出容器',
 CHILD_OUT_OF_PARENT: '子元素越出父容器',
 TEXT_CLIPPED: '文字被裁切',
 OUT_OF_CANVAS: '超出画布',
 OVERLAP: '元素重叠',
 OCCLUDED: '文字被遮挡',
 TEXT_TRUNCATED: '文本被截断',
 FONT_TOO_SMALL: '字号过小',
 LOW_CONTRAST: '对比度过低',
 ENGINE_ERROR: '引擎异常',
 };

 function mergeOpts(user) {
 const o = Object.assign({}, DEFAULTS, user || {});
 if (user && user.rules) o.rules = user.rules;
 else o.rules = {};
 return o;
 }

 function cssPath(el, root) {
 if (!el || el === root) return el && el.classList && el.classList.contains('slide') ? '.slide' : el.tagName.toLowerCase();
 const parts = [];
 let cur = el;
 while (cur && cur !== root && cur.nodeType === 1) {
 let part = cur.tagName.toLowerCase();
 if (cur.id) {
 parts.unshift('#' + CSS.escape(cur.id));
 break;
 }
 const parent = cur.parentElement;
 if (parent) {
 const sibs = [...parent.children].filter((c) => c.tagName === cur.tagName);
 if (sibs.length > 1) {
 const idx = sibs.indexOf(cur) + 1;
 part += ':' + idx;
 }
 }
 if (cur.classList && cur.classList.length) {
 const cls = [...cur.classList].slice(0, 2).map((c) => '.' + CSS.escape(c)).join('');
 part += cls;
 }
 parts.unshift(part);
 cur = parent;
 }
 return parts.join(' > ');
 }

 function visible(el) {
 if (!el || el.nodeType !== 1) return false;
 const st = getComputedStyle(el);
 if (st.display === 'none' || st.visibility === 'hidden' || Number(st.opacity) === 0) return false;
 const r = el.getBoundingClientRect();
 return r.width > 0.5 && r.height > 0.5;
 }

 function hasBg(el) {
 const st = getComputedStyle(el);
 const bg = st.backgroundColor;
 if (!bg || bg === 'transparent' || bg === 'rgba(0, 0, 0, 0)') {
 if (st.backgroundImage && st.backgroundImage !== 'none') return true;
 return false;
 }
 const m = bg.match(/rgba?\(([^)]+)\)/);
 if (m) {
 const parts = m[1].split(',').map((x) => Number(x.trim()));
 if (parts.length === 4 && parts[3] === 0) return false;
 }
 return true;
 }

 function hasBorder(el) {
 const st = getComputedStyle(el);
 return (
 ['borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth'].some(
 (k) => (parseFloat(st[k]) || 0) > 0.01
 )
 );
 }

 // 「有色块或描边」的盒子才让溢出肉眼可见；裸容器上的溢出只是排布松弛
 function hasSurface(el) {
 return hasBg(el) || hasBorder(el);
 }

 // 最近的可见盒（卡片）。越出它才是肉眼可见的破版；只越出自身内容框多为行盒外扩。
 function nearestSurface(el, slide) {
 let cur = el.parentElement;
 while (cur && cur !== slide) {
 if (cur.nodeType === 1 && hasSurface(cur)) return cur;
 cur = cur.parentElement;
 }
 return null;
 }

 const SIDE_CN = { left: '左', top: '上', right: '右', bottom: '下' };

 /**
 * 文字框相对内容框的四边溢出量。左/上只有在文字真的越到内容框左/上之外才是正数；
 * 「居中/右对齐文字离左边框的距离」不是溢出（旧版按 tb.x - box.x 算，实测把 148px 内边距报成溢出）。
 * 导出给 scripts/test_slide_audit_overflow_geometry.py 做无浏览器回归。
 */
 function overflowSides(boxRect, textRect, tol) {
 return {
 left: boxRect.x - textRect.x - tol,
 top: boxRect.y - textRect.y - tol,
 right: textRect.right - boxRect.right - tol,
 bottom: textRect.bottom - boxRect.bottom - tol,
 };
 }

 function inlineStyle(el) {
 return (el.getAttribute && el.getAttribute('style')) || '';
 }

 function textSample(el) {
 const t = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
 return t.slice(0, 80);
 }

 function parseColor(str) {
 if (!str) return null;
 const m = String(str).match(/rgba?\(([^)]+)\)/);
 if (!m) {
 if (str === 'transparent') return null;
 return null;
 }
 const p = m[1].split(',').map((x) => Number(x.trim()));
 const a = p.length === 4 ? p[3] : 1;
 if (a === 0) return null;
 return { r: p[0], g: p[1], b: p[2], a };
 }

 function relLuminance(c) {
 const f = (v) => {
 v /= 255;
 return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
 };
 return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
 }

 function contrastRatio(fg, bg) {
 const L1 = relLuminance(fg);
 const L2 = relLuminance(bg);
 const hi = Math.max(L1, L2);
 const lo = Math.min(L1, L2);
 return (hi + 0.05) / (lo + 0.05);
 }

 function resolveBg(el, slide) {
 let cur = el;
 while (cur && cur !== slide.parentElement) {
 const c = parseColor(getComputedStyle(cur).backgroundColor);
 if (c && c.a > 0.05) return { color: c, approx: false };
 const img = getComputedStyle(cur).backgroundImage;
 if (img && img !== 'none') {
 const m = img.match(/rgba?\(([^)]+)\)/);
 if (m) {
 const p = m[1].split(',').map((x) => Number(x.trim()));
 return { color: { r: p[0], g: p[1], b: p[2], a: 1 }, approx: true };
 }
 }
 cur = cur.parentElement;
 }
 return { color: { r: 255, g: 255, b: 255, a: 1 }, approx: true };
 }

 function contentBox(el) {
 const r = el.getBoundingClientRect();
 const st = getComputedStyle(el);
 const pl = parseFloat(st.paddingLeft) || 0;
 const pr = parseFloat(st.paddingRight) || 0;
 const pt = parseFloat(st.paddingTop) || 0;
 const pb = parseFloat(st.paddingBottom) || 0;
 return {
 x: r.left + pl,
 y: r.top + pt,
 w: Math.max(0, r.width - pl - pr),
 h: Math.max(0, r.height - pt - pb),
 right: r.right - pr,
 bottom: r.bottom - pb,
 };
 }

 /* border 内侧（含 padding）：CSS overflow:hidden 的裁剪区就是这一块。
    误用 contentBox 会把 padding 内本来就可见的文字报成「被裁切」。 */
 function paddingBox(el) {
 const r = el.getBoundingClientRect();
 const st = getComputedStyle(el);
 const bl = parseFloat(st.borderLeftWidth) || 0;
 const br = parseFloat(st.borderRightWidth) || 0;
 const bt = parseFloat(st.borderTopWidth) || 0;
 const bb = parseFloat(st.borderBottomWidth) || 0;
 return {
 x: r.left + bl,
 y: r.top + bt,
 w: Math.max(0, r.width - bl - br),
 h: Math.max(0, r.height - bt - bb),
 right: r.right - br,
 bottom: r.bottom - bb,
 };
 }

 /* 内容外接框：后代所有文字行 ∪ 有底色/描边的子盒 ∪ <img>。
    判据是「卡里的内容」是否装得下，不是「某段文字相对自己的盒子」。后者会把
    居中留白、行盒外扩误报成溢出，前者才能覆盖「图 + 图注把卡片撑破」这类
    结构性溢出。 */
 function contentUnion(el) {
 let u = null;
 const add = (r) => {
 if (!r || r.width < 0.5 || r.height < 0.5) return;
 const box = { x: r.left, y: r.top, w: r.width, h: r.height, right: r.right, bottom: r.bottom };
 if (!u) {
 u = box;
 return;
 }
 u = {
 x: Math.min(u.x, box.x),
 y: Math.min(u.y, box.y),
 right: Math.max(u.right, box.right),
 bottom: Math.max(u.bottom, box.bottom),
 };
 u.w = u.right - u.x;
 u.h = u.bottom - u.y;
 };
 const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, null, false);
 let node;
 while ((node = walker.nextNode())) {
 if (!node.nodeValue || !node.nodeValue.trim()) continue;
 const pe = node.parentElement;
 if (!pe || /^(SCRIPT|STYLE)$/i.test(pe.tagName)) continue;
 try {
 const range = document.createRange();
 range.selectNodeContents(node);
 for (const r of range.getClientRects()) add(r);
 } catch {
 /* 跨节点 Range 失败不致命，跳过这一行 */
 }
 }
 for (const child of el.querySelectorAll('*')) {
 if (/^(SCRIPT|STYLE|SVG)$/i.test(child.tagName)) continue;
 const cp = getComputedStyle(child);
 if (cp.visibility === 'hidden' || cp.display === 'none') continue;
 const own = (child.innerText || '').trim();
 if (own) continue; // 有文字的子节点已由 Range 覆盖
 const hasSurface =
 (parseColor(cp.backgroundColor) || { a: 0 }).a > 0.02 ||
 cp.backgroundImage !== 'none' ||
 ['borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth'].some(
 (k) => (parseFloat(cp[k]) || 0) > 0
 );
 if (hasSurface || child.tagName === 'IMG' || child.tagName === 'CANVAS' || child.tagName === 'VIDEO') {
 add(child.getBoundingClientRect());
 }
 }
 return u;
 }

 function hasSurfaceBox(el) {
 const st = getComputedStyle(el);
 const bg = parseColor(st.backgroundColor);
 return (bg && bg.a > 0.02) || st.backgroundImage !== 'none' || (parseFloat(st.borderTopWidth) || 0) > 0;
 }

 function clipsOverflow(el) {
 const st = getComputedStyle(el);
 return /hidden|clip/.test(`${st.overflow}${st.overflowX}${st.overflowY}`);
 }


 function textRangeBox(el) {
 try {
 const range = document.createRange();
 range.selectNodeContents(el);
 const rects = [...range.getClientRects()].filter((r) => r.width > 0 && r.height > 0);
 if (!rects.length) return null;
 let L = Infinity, T = Infinity, R = -Infinity, B = -Infinity;
 for (const r of rects) {
 L = Math.min(L, r.left);
 T = Math.min(T, r.top);
 R = Math.max(R, r.right);
 B = Math.max(B, r.bottom);
 }
 return { x: L, y: T, w: R - L, h: B - T, right: R, bottom: B };
 } catch {
 return null;
 }
 }

 function toSlideRect(abs, slideRect) {
 return {
 x: abs.x,
 y: abs.y,
 w: abs.w,
 h: abs.h,
 rx: Math.round((abs.x - slideRect.left) * 10) / 10,
 ry: Math.round((abs.y - slideRect.top) * 10) / 10,
 };
 }

 function intersect(a, b) {
 const left = Math.max(a.x, b.x);
 const top = Math.max(a.y, b.y);
 const right = Math.min(a.x + a.w, b.x + b.w);
 const bottom = Math.min(a.y + a.h, b.y + b.h);
 const w = right - left;
 const h = bottom - top;
 if (w <= 0 || h <= 0) return null;
 return { x: left, y: top, w, h, right, bottom };
 }

 function walk(root, fn) {
 const stack = [root];
 while (stack.length) {
 const el = stack.pop();
 if (!el || el.nodeType !== 1) continue;
 fn(el);
 const kids = el.children;
 for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]);
 }
 }

 function isDecor(el) {
 if (!el || el.nodeType !== 1) return false;
 if (el.getAttribute('aria-hidden') === 'true' || el.hasAttribute('data-decor')) return true;
 if (el.classList && (el.classList.contains('bg') || el.classList.contains('decor'))) return true;
 // 纯 CSS 三角箭头头
 if (el.tagName === 'I' && !((el.innerText || '').trim())) return true;
 return false;
 }

 function isTextish(el) {
 if (isDecor(el)) return false;
 const tag = el.tagName;
 if (/^(SCRIPT|STYLE|META|LINK|BR|HR|IMG|SVG|PATH|I|B)$/i.test(tag) && !el.innerText) return false;
 const t = (el.innerText || '').trim();
 if (!t) return false;
 // leaf-ish: prefer elements whose direct text or only short children
 const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
 if (own) return true;
 if (/^(P|H1|H2|H3|H4|H5|H6|SPAN|LI|LABEL|A|TD|TH|BUTTON)$/i.test(tag)) return true;
 return false;
 }

 function suggestGrow(el, needH, slideBottom, slideTop) {
 const st = getComputedStyle(el);
 const h = el.getBoundingClientRect().height;
 const sug = [];
 const newH = Math.ceil(h + needH + 2);
 const top = el.getBoundingClientRect().top;
 sug.push({ from: `height:${Math.round(h)}px`, to: `height:${newH}px` });
 if (top - slideTop + newH > slideBottom - slideTop) {
 const shift = Math.ceil(top - slideTop + newH - (slideBottom - slideTop) + 4);
 sug.push({
 from: `top:${Math.round(top - slideTop)}px`,
 to: `top:${Math.max(0, Math.round(top - slideTop - shift))}px`,
 note: '加高后可能超出画布底部',
 });
 }
 if (st.height === 'auto' || !el.style.height) {
 sug[0].note = sug[0].note || '需显式写 height';
 }
 return sug;
 }

 function findSlides(opts) {
 const slides = [...document.querySelectorAll('.slide')];
 if (slides.length) return slides;
 if (!opts.includeShell && document.querySelector('iframe')) {
 return { skipped: true, reason: '播放器外壳页（含 iframe，无 .slide）' };
 }
 // fallback: body as single canvas
 return [document.body];
 }

 function runAudit(userOpts) {
 const opts = mergeOpts(userOpts);
 const found = findSlides(opts);
 if (found && found.skipped) {
 return { skipped: true, meta: { reason: found.reason }, slides: [], issues: [], stats: { error: 0, warning: 0, info: 0 } };
 }

 const issues = [];
 const slideInfos = [];
 const enabled = (name) => opts.rules[name] !== false;

 found.forEach((slide, si) => {
 try {
 auditSlide(slide, si);
 } catch (err) {
 // 引擎异常必须显式落成 error：否则该页会「零 issue」地混进交付，
 // 看起来像体检通过（实测 2026-10-29 就有一页什么都没报出来）。
 const msg = String((err && err.message) || err || 'unknown').slice(0, 160);
 issues.push({
 rule: 'ENGINE_ERROR',
 severity: 'error',
 slide: si + 1,
 path: '.slide',
 tag: (slide.tagName || 'div').toLowerCase(),
 text: '',
 style: '',
 rect: null,
 message: `几何引擎在该页抛异常，该页结论不可信：${msg}`,
 data: { suggestions: [{ to: '修复页面脚本/结构后重跑 audit；此页按未通过处理' }] },
 });
 }

 });

 function auditSlide(slide, si) {
 const slideIndex = si + 1;
 const sr = slide.getBoundingClientRect();
 const slideW = Math.round(sr.width) || 1280;
 const slideH = Math.round(sr.height) || 768;
 const counts = { error: 0, warning: 0, info: 0 };
 const push = (it) => {
 it.slide = slideIndex;
 it.ruleTitle = RULE_TITLE[it.rule] || it.rule;
 issues.push(it);
 counts[it.severity] = (counts[it.severity] || 0) + 1;
 };

 const nodes = [];
 walk(slide, (el) => {
 if (el === slide) return;
 if (!visible(el)) return;
 nodes.push(el);
 });

 // OUT_OF_CANVAS
 if (enabled('OUT_OF_CANVAS')) {
 for (const el of nodes) {
 if (isDecor(el)) continue;
 const r = el.getBoundingClientRect();
 const tol = opts.overflowTol;
 const ox = Math.max(0, sr.left - r.left - tol, r.right - sr.right - tol);
 const oy = Math.max(0, sr.top - r.top - tol, r.bottom - sr.bottom - tol);
 if (ox > 0 || oy > 0) {
 // ignore tiny decorative overflows
 if (r.width < 2 || r.height < 2) continue;
 push({
 rule: 'OUT_OF_CANVAS',
 severity: 'error',
 path: cssPath(el, slide),
 tag: el.tagName.toLowerCase(),
 text: textSample(el),
 style: inlineStyle(el),
 rect: toSlideRect({ x: r.left, y: r.top, w: r.width, h: r.height }, sr),
 message: `内容超出画布约 ${Math.ceil(Math.max(ox, oy))}px`,
 data: { suggestions: [{ to: '缩小尺寸或移入画布内（质量 1280×768）' }] },
 });
 }
 }
 }

 // TEXT_OVERFLOW + TEXT_CLIPPED + TEXT_TRUNCATED + FONT + CONTRAST
 for (const el of nodes) {
 if (!isTextish(el)) continue;
 const st = getComputedStyle(el);
 const fontPx = parseFloat(st.fontSize) || 0;
 const box = contentBox(el);
 const tb = textRangeBox(el);
 const r = el.getBoundingClientRect();

 if (enabled('FONT_TOO_SMALL') && fontPx > 0 && fontPx + 0.01 < opts.minFontSize) {
 // only report on leaf text containers to reduce noise
 const hasTextChild = [...el.children].some((c) => isTextish(c));
 if (!hasTextChild) {
 push({
 rule: 'FONT_TOO_SMALL',
 severity: 'info',
 path: cssPath(el, slide),
 tag: el.tagName.toLowerCase(),
 text: textSample(el),
 style: inlineStyle(el),
 rect: toSlideRect({ x: r.left, y: r.top, w: r.width, h: r.height }, sr),
 message: `字号 ${fontPx.toFixed(1)}px < ${opts.minFontSize}px`,
 data: { suggestions: [{ from: `font-size:${fontPx}px`, to: `font-size:${opts.minFontSize}px` }] },
 });
 }
 }

 if (enabled('TEXT_TRUNCATED') && st.whiteSpace === 'nowrap' && el.scrollWidth > el.clientWidth + opts.overflowTol) {
 // Hard：说明性正文被 nowrap 截断须改页（与 TEXT_CLIPPED 同级，禁靠 ellipsis「看起来整齐」）
 push({
 rule: 'TEXT_TRUNCATED',
 severity: 'error',
 path: cssPath(el, slide),
 tag: el.tagName.toLowerCase(),
 text: textSample(el),
 style: inlineStyle(el),
 rect: toSlideRect({ x: r.left, y: r.top, w: r.width, h: r.height }, sr),
 message: `nowrap 截断：scrollWidth ${el.scrollWidth} > clientWidth ${el.clientWidth}`,
 data: { suggestions: [{ from: 'white-space:nowrap', to: 'white-space:normal' }] },
 });
 }

 if (tb && enabled('TEXT_OVERFLOW')) {
 const own = overflowSides(box, tb, opts.overflowTol);
 // 最近的可见盒（卡片）。文字装得进自己的盒子、却越出卡片，同样是溢出。
 const host = nearestSurface(el, slide);
 const leak = host ? overflowSides(contentBox(host), tb, opts.overflowTol) : own;
 const ownMax = Math.max(own.left, own.top, own.right, own.bottom);
 const leakMax = Math.max(leak.left, leak.top, leak.right, leak.bottom);
 // 自身盒 vs 自己的文字：auto 高度的元素两者本就同一个盒子，差异只是行盒上下
 // 各多出几像素（对称）。这类"上下越界"渲染出来完全正常，报 error 会让交付件
 // 的封面/章节页永远"有硬伤"（8px 容差同理）。
 const need = Math.max(ownMax, leakMax);
 if (need > 2) {
 const wins = ownMax >= leakMax ? own : leak;
 const symmetric = (wins.top > 0 && wins.bottom > 0) || (wins.left > 0 && wins.right > 0);
 if (symmetric && need < 12) continue;
 const sides = Object.keys(wins)
 .filter((k) => wins[k] > 0)
 .sort((a, b) => wins[b] - wins[a]);
 const clipped = /(hidden|clip)/.test(`${st.overflow}${st.overflowX}${st.overflowY}`);
 // 被裁，或越出最近的可见盒 ≥6px → error；
 // 只越出自身内容框（行盒外扩、居中留白）→ warning，不改页。
 const sev = clipped || leakMax >= 6 ? 'error' : 'warning';
 push({
 rule: 'TEXT_OVERFLOW',
 severity: sev,
 path: cssPath(el, slide),
 tag: el.tagName.toLowerCase(),
 text: textSample(el),
 style: inlineStyle(el),
 rect: toSlideRect(tb, sr),
 message: `文字超出内容区约 ${Math.ceil(need)}px（${sides.map((k) => SIDE_CN[k]).join('')}越界）`,
 data: {
 // 供 overflow_autofix 算「缩到多大字号才放得下」：文字叶子常没有自己的
 // height（高度由父卡定），只靠 style 里的 height 取不到承载高度，会算不出来。
 boxH: Math.round(host ? contentBox(host).h : box.h),
 overflowPx: Math.ceil(need),
 suggestions:
 sides[0] === 'left' || sides[0] === 'right'
 ? [
 {
 from: `width:${Math.round(r.width)}px`,
 to: `width:${Math.ceil(r.width + need + 2)}px`,
 note: '横向溢出：加宽盒子、缩短措辞，或把文字改成换行',
 },
 ]
 : suggestGrow(el, need, sr.bottom, sr.top),
 },
 });
 }
 }

 if (enabled('TEXT_CLIPPED')) {
 // 裁剪区 = 所有 overflow:hidden/clip 祖先的 padding box 交集。
 // 旧写法只取最近一层、且用 border box，既会把 padding 内可见的文字误报成裁切，
 // 也漏掉「最近一层没裁、外层裁」的情况。
 let clip = null;
 let cur = el.parentElement;
 let guard = 0;
 while (cur && cur !== slide.parentElement && guard++ < 40) {
 if (clipsOverflow(cur)) {
 const pb = paddingBox(cur);
 clip = clip ? intersect(clip, pb) : pb;
 }
 if (cur === slide) break;
 cur = cur.parentElement;
 }
 if (clip) {
 const tr = tb || { x: r.left, y: r.top, w: r.width, h: r.height, right: r.right, bottom: r.bottom };
 const inter = intersect({ x: tr.x, y: tr.y, w: tr.w, h: tr.h }, clip);
 const total = Math.max(1, tr.w * tr.h);
 const visibleRatio = inter ? (inter.w * inter.h) / total : 0;
 const cut = Math.max(
 0,
 tr.right - clip.right,
 clip.x - tr.x,
 tr.bottom - clip.bottom,
 clip.y - tr.y
 );
 // ≥6px 才算「看得见的裁切」；更小的差值多为行盒/descender 噪声
 if (cut >= 6) {
 push({
 rule: 'TEXT_CLIPPED',
 severity: visibleRatio < 0.5 ? 'error' : 'warning',
 path: cssPath(el, slide),
 tag: el.tagName.toLowerCase(),
 text: textSample(el),
 style: inlineStyle(el),
 rect: toSlideRect({ x: tr.x, y: tr.y, w: tr.w, h: tr.h }, sr),
 message:
 visibleRatio < 0.5
 ? '文字被祖先 overflow:hidden 裁掉大半，几乎不可见'
 : `文字被祖先裁掉约 ${Math.ceil(cut)}px（可见 ${Math.round(visibleRatio * 100)}%）`,
 data: { suggestions: [{ to: '提高父容器高度或取消 overflow:hidden' }] },
 });
 }
 }
 }

 if (enabled('LOW_CONTRAST')) {
 const fg = parseColor(st.color);
 if (fg) {
 const bgInfo = resolveBg(el, slide);
 const ratio = contrastRatio(fg, bgInfo.color);
 if (ratio + 0.01 < opts.minContrast) {
 push({
 rule: 'LOW_CONTRAST',
 severity: ratio < 2 ? 'error' : 'warning',
 path: cssPath(el, slide),
 tag: el.tagName.toLowerCase(),
 text: textSample(el),
 style: inlineStyle(el),
 rect: toSlideRect({ x: r.left, y: r.top, w: r.width, h: r.height }, sr),
 message: `对比度 ${ratio.toFixed(2)} < ${opts.minContrast}${bgInfo.approx ? '（approx）' : ''}`,
 data: { suggestions: [{ to: '加深文字或提亮/压暗背景' }] },
 });
 }
 }
 }
 }

 // 容器口径 TEXT_OVERFLOW：把卡片里所有文字行、有底色/描边的子盒、<img>
 // 并成一个内容外接框，再和卡片内容框比。文字级检查只看「某段文字 vs 自己
 // 的盒子」，覆盖不到「图 + 图注把卡片撑破」。
 if (enabled('TEXT_OVERFLOW') || enabled('CARD_UNDERFILL')) {
 for (const el of nodes) {
 if (el === slide || isDecor(el)) continue;
 const surface = hasSurfaceBox(el);
 const clip = clipsOverflow(el);
 const scrolls = el.scrollHeight > el.clientHeight + 2;
 if (!surface && !clip && !scrolls) continue;
 const cbox = contentBox(el);
 if (cbox.h < 8 || cbox.w < 8) continue;
 const cb = contentUnion(el);
 if (!cb) continue;
 const over = overflowSides(cbox, cb, opts.overflowTol);
 const maxOver = Math.max(over.left, over.top, over.right, over.bottom);

 if (enabled('TEXT_OVERFLOW') && maxOver >= 6) {
 const path = cssPath(el, slide);
 // 文字级已在同一张卡（本条 path 或它的子节点）报过 → 不重复报（一条溢出只留一条）
 const dup = issues.some(
 (i) =>
 i.slide === slideIndex &&
 i.rule === 'TEXT_OVERFLOW' &&
 (i.path === path || String(i.path).startsWith(path + ' > '))
 );
 if (!dup) {
 const sides = ['top', 'right', 'bottom', 'left']
 .filter((k) => over[k] > 0)
 .sort((a, b) => over[b] - over[a]);
 const sev = clip || (surface && maxOver >= 6) ? 'error' : 'warning';
 push({
 rule: 'TEXT_OVERFLOW',
 severity: sev,
 path,
 tag: el.tagName.toLowerCase(),
 text: textSample(el),
 style: inlineStyle(el),
 rect: toSlideRect(cb, sr),
 message:
 `容器内容区 ${Math.round(cbox.w)}×${Math.round(cbox.h)}px，实际内容 ` +
 `${Math.round(cb.w)}×${Math.round(cb.h)}px → ${sides.map((k) => SIDE_CN[k]).join('、')}越界 ` +
 `约 ${Math.ceil(maxOver)}px`,
 data: {
 container: true,
 hasImage: !!el.querySelector('img'),
 sides,
 suggestions: clip
 ? [{ to: '缩小内容或加高容器（overflow:hidden 会把越界部分直接裁掉）' }]
 : [{ to: '图卡用 .fig 让图让位给图注；表格用 height:100%；仍不够则改文案或加高' }],
 },
 });
 }
 }

 // 卡内空白比（Soft）：定高卡里内容只占一半 → 观感空。只记不改页。
 if (enabled('CARD_UNDERFILL') && surface && !clip && maxOver < 3) {
 if (cbox.h >= 160 && cbox.w >= 240) {
 const fill = cb.h / cbox.h;
 if (fill < 0.6) {
 push({
 rule: 'CARD_UNDERFILL',
 severity: 'warning',
 path: cssPath(el, slide),
 tag: el.tagName.toLowerCase(),
 text: textSample(el),
 style: inlineStyle(el),
 rect: toSlideRect(cbox, sr),
 message: `卡内内容只占卡高 ${Math.round(fill * 100)}%（<60%），留白偏大`,
 data: { suggestions: [{ to: '补一条要点/图，或缩小卡高（只记录，不改页）' }] },
 });
 }
 }
 }
 }
 }

 // CHILD_OUT_OF_PARENT
 if (enabled('CHILD_OUT_OF_PARENT')) {
 for (const el of nodes) {
 if (isDecor(el)) continue;
 const parent = el.parentElement;
 if (!parent || parent === slide) continue;
 const pr = parent.getBoundingClientRect();
 const er = el.getBoundingClientRect();
 const tol = opts.overflowTol;
 const out =
 er.left < pr.left - tol ||
 er.top < pr.top - tol ||
 er.right > pr.right + tol ||
 er.bottom > pr.bottom + tol;
 if (!out) continue;
 // de-dupe if TEXT_OVERFLOW already on same axis parent
 const already = issues.some(
 (i) =>
 i.slide === slideIndex &&
 i.rule === 'TEXT_OVERFLOW' &&
 (i.path === cssPath(parent, slide) || i.path === cssPath(el, slide))
 );
 if (already) continue;
 push({
 rule: 'CHILD_OUT_OF_PARENT',
 severity: 'warning',
 path: cssPath(el, slide),
 tag: el.tagName.toLowerCase(),
 text: textSample(el),
 style: inlineStyle(el),
 rect: toSlideRect({ x: er.left, y: er.top, w: er.width, h: er.height }, sr),
 message: '子元素越出父容器可视范围',
 data: { suggestions: [{ to: '调整子元素尺寸或父容器 padding/height' }] },
 });
 }
 }

 // OVERLAP among sibling textish / cards（跳过全幅 .bg）
 if (enabled('OVERLAP')) {
 const cands = nodes.filter((el) => {
 if (!visible(el) || isDecor(el)) return false;
 const r = el.getBoundingClientRect();
 if (r.width < opts.minOverlapDim || r.height < opts.minOverlapDim) return false;
 return isTextish(el) || hasBg(el) || el.tagName === 'ARTICLE';
 });
 for (let i = 0; i < cands.length; i++) {
 for (let j = i + 1; j < cands.length; j++) {
 const a = cands[i];
 const b = cands[j];
 if (a.contains(b) || b.contains(a)) continue;
 if (a.parentElement !== b.parentElement) continue;
 const ra = a.getBoundingClientRect();
 const rb = b.getBoundingClientRect();
 const hit = intersect(
 { x: ra.left, y: ra.top, w: ra.width, h: ra.height },
 { x: rb.left, y: rb.top, w: rb.width, h: rb.height }
 );
 if (!hit) continue;
 if (hit.w < opts.minOverlapDim || hit.h < opts.minOverlapDim) continue;
 // suppress line-box edge kisses: small overlap relative to min side
 const minSide = Math.min(ra.width, ra.height, rb.width, rb.height);
 if (hit.w < minSide * 0.2 && hit.h < 4) continue;
 const bothText = isTextish(a) && isTextish(b);
 push({
 rule: 'OVERLAP',
 severity: bothText ? 'error' : 'warning',
 path: cssPath(a, slide) + ' ∩ ' + cssPath(b, slide),
 tag: a.tagName.toLowerCase(),
 text: textSample(a),
 style: inlineStyle(a),
 rect: toSlideRect(hit, sr),
 message: `兄弟元素重叠 ${Math.round(hit.w)}×${Math.round(hit.h)}`,
 data: { suggestions: [{ to: '拉开间距或缩小其中一方' }] },
 });
 }
 }
 }

 // OCCLUDED — sample text centers with elementFromPoint
 if (enabled('OCCLUDED')) {
 for (const el of nodes) {
 if (!isTextish(el)) continue;
 const r = el.getBoundingClientRect();
 if (r.width < 8 || r.height < 8) continue;
 const step = Math.max(8, opts.sampleStep);
 let hits = 0;
 let samples = 0;
 for (let y = r.top + 4; y < r.bottom - 4; y += step) {
 for (let x = r.left + 4; x < r.right - 4; x += step) {
 samples++;
 const topEl = document.elementFromPoint(x, y);
 if (!topEl) continue;
 if (topEl === el || el.contains(topEl) || topEl.contains(el)) continue;
 // ignore transparent overlays without text
 const tst = getComputedStyle(topEl);
 if (Number(tst.opacity) < 0.15) continue;
 hits++;
 }
 }
 if (samples > 0 && hits / samples >= opts.occludeRatio) {
 push({
 rule: 'OCCLUDED',
 severity: 'error',
 path: cssPath(el, slide),
 tag: el.tagName.toLowerCase(),
 text: textSample(el),
 style: inlineStyle(el),
 rect: toSlideRect({ x: r.left, y: r.top, w: r.width, h: r.height }, sr),
 message: `约 ${Math.round((hits / samples) * 100)}% 采样点被上层元素挡住`,
 data: { suggestions: [{ to: '调整 z-index 或移开遮挡层' }] },
 });
 }
 }
 }

 slideInfos.push({
 index: slideIndex,
 width: slideW,
 height: slideH,
 rect: { x: sr.left, y: sr.top, w: sr.width, h: sr.height },
 counts,
 });
 }
 const stats = { error: 0, warning: 0, info: 0 };
 for (const it of issues) stats[it.severity] = (stats[it.severity] || 0) + 1;
 return { slides: slideInfos, issues, stats };
 }

 function annotate(result) {
 const old = document.getElementById('__slide_audit_overlay__');
 if (old) old.remove();
 const root = document.createElement('div');
 root.id = '__slide_audit_overlay__';
 root.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483646;';
 for (const it of result.issues || []) {
 if (!it.rect) continue;
 const c = it.severity === 'error' ? '#e5342c' : it.severity === 'warning' ? '#f5a623' : '#2b7de9';
 const box = document.createElement('div');
 box.style.cssText =
 `position:absolute;left:${it.rect.x}px;top:${it.rect.y}px;width:${it.rect.w}px;height:${it.rect.h}px;` +
 `border:2px dashed ${c};background:${c}22;box-sizing:border-box;`;
 root.appendChild(box);
 }
 document.documentElement.appendChild(root);
 }

 window.__SLIDE_AUDIT__ = runAudit;
 window.__SLIDE_AUDIT_ANNOTATE__ = annotate;
 // 纯几何函数只在测试里用（scripts/test_slide_audit_overflow_geometry.py），不参与页面审计
 window.__SLIDE_AUDIT_GEOM__ = { overflowSides };
})();
