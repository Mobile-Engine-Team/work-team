// 01 - 获取短信验证码 POST /mwweb/auth/getAuthCode
// 流程：先不带 dog 直接请求（可能直接 200）；4006 则自动解 tianai-captcha 滑块后重试。
// 成功后把 { state, phone } 写入 tmp/yunxi-session.json 的 authCodeState 字段，供 02 使用。
// 用法：node scripts/yunxi/01-getauthcode.mjs [手机号]
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { API_PREFIX, getPhone, post, printResult, saveSession, sleep } from "./lib.mjs";

// sharp 不在依赖清单里，直接用 repo pnpm store 里的副本（pnpm install 过即存在）
const repoRoot = fileURLToPath(new URL("../../", import.meta.url));
const require = createRequire(`${repoRoot}package.json`);
const sharp = require(`${repoRoot}node_modules/.pnpm/sharp@0.34.5/node_modules/sharp`);

const PHONE = getPhone();
const PATH = "/mwweb/auth/getAuthCode";

console.log(`target: ${API_PREFIX}${PATH}  phone=${PHONE}`);
console.log("注意：成功后会真实发送短信验证码到该手机号");

// tianai-captcha 1.5.5 新版 track 结构（详见 tmp/getauthcode-test/ 笔记）：
// 校验逻辑只比 (末点x - 首点x)/bgImageWidth 与缺口百分比，容差 ±2%，
// 所以首点 x 必须为 0、末点 x = 缺口位置。
function makeTrack(finalX, y, w = 600, h = 360) {
  const steps = 24;
  const pts = [];
  for (let i = 0; i < steps; i++) {
    const f = i / (steps - 1);
    const eased = f * f * (3 - 2 * f); // smoothstep 缓动，模拟人手
    pts.push({ x: Math.round(finalX * eased * 100) / 100, y, t: Math.round(50 + f * 1050), type: "MOVE" });
  }
  return {
    bgImageWidth: w,
    bgImageHeight: h,
    templateImageWidth: 110,
    templateImageHeight: h,
    startTime: 0,
    stopTime: 1100,
    left: finalX,
    top: y,
    trackList: pts,
    data: null,
  };
}

// 用滑块模板图（带 alpha）的边框像素与背景图边缘做相关，定位缺口 x 候选
async function findGapCandidates(captcha) {
  const bgBuf = Buffer.from(captcha.backgroundImage.replace(/^data:image\/\w+;base64,/, ""), "base64");
  const tmplBuf = Buffer.from(captcha.templateImage.replace(/^data:image\/\w+;base64,/, ""), "base64");
  const W = captcha.backgroundImageWidth || 600;
  const H = captcha.backgroundImageHeight || 360;
  const TW = captcha.templateImageWidth || 110;
  const TH = captcha.templateImageHeight || H;
  const [bg, tmpl] = await Promise.all([
    sharp(bgBuf).resize(W, H).raw().toBuffer({ resolveWithObject: true }),
    sharp(tmplBuf).resize(TW, TH).raw().toBuffer({ resolveWithObject: true }),
  ]);
  const bgGray = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) {
    const o = i * bg.info.channels;
    bgGray[i] = 0.299 * bg.data[o] + 0.587 * bg.data[o + 1] + 0.114 * bg.data[o + 2];
  }
  const tmplA = new Float32Array(TW * TH);
  for (let i = 0; i < TW * TH; i++) tmplA[i] = tmpl.data[i * tmpl.info.channels + 3];
  const borderPts = [];
  for (let y = 0; y < TH; y++) {
    for (let x = 0; x < TW; x++) {
      if (tmplA[y * TW + x] < 60) continue;
      let edge = x === 0 || y === 0 || x === TW - 1 || y === TH - 1;
      if (!edge) {
        for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
          if (tmplA[(y + dy) * TW + (x + dx)] < 60) {
            edge = true;
            break;
          }
        }
      }
      if (edge) borderPts.push([x, y]);
    }
  }
  const bgEdge = new Float32Array(W * H);
  for (let y = 1; y < H - 1; y++) {
    for (let x = 1; x < W - 1; x++) {
      const gx = bgGray[y * W + x + 1] - bgGray[y * W + x - 1];
      const gy = bgGray[(y + 1) * W + x] - bgGray[(y - 1) * W + x];
      bgEdge[y * W + x] = Math.sqrt(gx * gx + gy * gy);
    }
  }
  const maxX = W - TW;
  const scores = new Float32Array(maxX + 1);
  for (const [tx, ty] of borderPts) {
    for (let x = 0; x <= maxX; x++) scores[x] += bgEdge[ty * W + (x + tx)];
  }
  const smooth = new Float32Array(maxX + 1);
  for (let x = 0; x <= maxX; x++) {
    let s = 0,
      n = 0;
    for (let d = -8; d <= 8; d++) {
      const i = x + d;
      if (i >= 0 && i <= maxX) {
        s += scores[i];
        n++;
      }
    }
    smooth[x] = s / n;
  }
  let best = 0,
    bestV = -1;
  for (let x = 0; x <= maxX; x++) {
    if (smooth[x] > bestV) {
      bestV = smooth[x];
      best = x;
    }
  }
  const sorted = [...scores].map((v, i) => ({ x: i, v })).sort((a, b) => b.v - a.v);
  return [best, sorted[0].x, sorted[1].x, sorted[2].x].filter((v, i, a) => a.indexOf(v) === i);
}

async function submitWithDog(id, x, dims) {
  const dog = makeTrack(x, 4, dims.w, dims.h);
  return post(PATH, { cat: PHONE, bizType: "LOGIN", ant: id, dog });
}

(async () => {
  // 第一步：不带 dog 直接请求，运气好直接 200
  const first = await post(PATH, { cat: PHONE, bizType: "LOGIN" });
  let code = printResult("getAuthCode(no dog)", first);

  let state = null;
  if (code === 200) {
    state = first.json.data;
  } else if (code === 4006) {
    // 需要滑块：自动破解，最多 5 轮（每轮 4006 都会换新验证码）
    for (let attempt = 1; attempt <= 5 && !state; attempt++) {
      const cap = first.json.data && attempt === 1 ? first.json.data : null;
      const captchaData = cap ?? (await post(PATH, { cat: PHONE, bizType: "LOGIN" })).json?.data;
      if (!captchaData?.captcha) {
        console.log("FAIL: 未拿到滑块数据");
        break;
      }
      const dims = {
        w: captchaData.captcha.backgroundImageWidth || 600,
        h: captchaData.captcha.backgroundImageHeight || 360,
      };
      const cands = await findGapCandidates(captchaData.captcha);
      console.log(`slider attempt ${attempt}: id=${captchaData.id.slice(0, 24)}... candidates=${cands.join(",")}`);
      for (const x of cands) {
        for (const dx of [0, 4, -4]) {
          const xx = x + dx;
          if (xx < 6 || xx > dims.w - 15) continue;
          const r = await submitWithDog(captchaData.id, xx, dims);
          const c = r.json?.code;
          console.log(`  x=${xx} -> code=${c} ${(r.json?.message || "").slice(0, 50)}`);
          if (c === 200) {
            state = r.json.data;
            break;
          }
          if (c !== 4006 && c !== 402) {
            console.log(`UNEXPECTED: ${JSON.stringify(r.json).slice(0, 300)}`);
            process.exit(1);
          }
          await sleep(200);
        }
        if (state) break;
      }
      if (!state) await sleep(400);
    }
  }

  if (!state) {
    console.log("FAIL: 滑块未通过，重跑本脚本再试（4006 = 缺口没对准，属概率问题）");
    process.exit(1);
  }

  console.log(`PASS getAuthCode  state=${String(state).slice(0, 20)}... (len=${String(state).length})`);
  saveSession({ authCodeState: { state, phone: PHONE, savedAt: new Date().toISOString() } });
  console.log(`已写入 tmp/yunxi-session.json 的 authCodeState。短信已发出，接着跑：node scripts/yunxi/02-login.mjs`);
})();
