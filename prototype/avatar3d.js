/* ============================================================
   全息舱 × 小智 · 全身 3D 形象引擎 (three.js r160, UMD 全局 THREE)

   window.HoloAvatar3D.create(canvas, opts) -> controller | null
     controller: setAvatar(id) / setPhoto({faceCanvas, palette})
                 setEmotion(e) / setState(s) / setSinging(bool) / setMouth(amp)
                 setTheme(c1, c2) / setActive(bool) / resize() / dispose()
                 getDebug()
   - 内置角色：robot(小智机甲) / cat(喵酱歌姬) / astro(星仔宇航员) / bun(团团团子)
   - photo：上传照片 → 全身 3D 人形（照片作为面部贴片 + 自动提取发色/衣色 + 发光小嘴）
   - 所有角色共用同一套「步态/手势/摇摆」姿态通道，按状态做全身动作：
       idle / listening / thinking / speaking / singing(随音乐节拍) / sleeping
   - v1.7 放歌舞台：singing 时右手持话筒（只在放歌模式出现）贴近嘴边，
     舞台灯/聚光灯/台面光环只在此刻显现；左手空手做舞台手势；
     口型由歌词音节包络驱动，并带元音口型（宽/圆）变化。
   - v1.9：一拍 0.85s（4 拍 = 一句歌词 3.4s）；舞台加台下观众荧光棒、灯柱跟歌词重音变亮、
     句尾点头收句 + 句首换气、角色专属舞台动作（猫甩尾 / 宇航员漂浮 / 团子小跳 / 机甲耸肩）；
     说话也带元音口型（setMouth(amp, wide) 说话同样生效）。
   ============================================================ */
(function (global) {
'use strict';

const T = global.THREE;
if (!T) {
  global.HoloAvatar3D = { supported: false, create: function () { return null; } };
  return;
}

/* ---------------- 小工具 ---------------- */
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const damp = (cur, to, k, dt) => cur + (to - cur) * (1 - Math.exp(-k * dt));
const rad = (d) => (d * Math.PI) / 180;
const BEAT_SEC = 0.85;   // 一拍 0.85s：4 拍 = 一句歌词（3.4s）= 伴奏一小节；与 app.js 的 LYRIC_BEAT 一致

const CAM_PRESET = {
  robot: { dist: 4.55, y: 1.10, ty: 1.02 },
  cat:   { dist: 4.65, y: 1.10, ty: 1.03 },
  astro: { dist: 4.95, y: 1.15, ty: 1.06 },
  bun:   { dist: 3.25, y: 0.78, ty: 0.64 },
  photo: { dist: 4.60, y: 1.10, ty: 1.02 },
};

const BASE_POSE = {
  bX: 0, bY: -0.012, bZ: 0, bRY: 0, bRX: 0, bRZ: 0,
  tRX: 0, tRY: 0, tRZ: 0, tSY: 1,
  hRX: 0.015, hRY: 0, hRZ: 0,
  aLsx: 0, aLsy: 0, aLsz: -0.2, aLex: -0.18, aLRz: 0,
  aRsx: 0, aRsy: 0, aRsz: 0.2, aRex: -0.18, aRRz: 0,
  lLhx: 0, lLhz: -0.04, lLk: 0.02,
  lRhx: 0, lRhz: 0.04, lRk: 0.02,
  tail: 0, ear: 0, leaf: 0, orb: 0.4,
};

/* ---------------- 上下文（统一释放 geometry / material / texture） ---------------- */
function newCtx() {
  return { geos: [], mats: [], texs: [], themeMats: [], glowMats: [] };
}
function regG(ctx, g) { ctx.geos.push(g); return g; }
function regM(ctx, m) { ctx.mats.push(m); return m; }

function pbr(ctx, color, o) {
  const p = Object.assign({ color: color, roughness: 0.46, metalness: 0.06 }, o || {});
  return regM(ctx, new T.MeshStandardMaterial(p));
}
function glow(ctx, color, o) {
  const p = Object.assign({
    color: color, emissive: color, emissiveIntensity: 1.0,
    roughness: 0.35, metalness: 0.0,
  }, o || {});
  const m = regM(ctx, new T.MeshStandardMaterial(p));
  m.userData.baseEmissive = p.emissiveIntensity;
  ctx.glowMats.push(m);
  return m;
}
function basic(ctx, color, o) {
  const p = Object.assign({ color: color }, o || {});
  return regM(ctx, new T.MeshBasicMaterial(p));
}
function add(parent, geo, mat, pos, rot, scl) {
  const m = new T.Mesh(geo, mat);
  if (pos) m.position.set(pos[0], pos[1], pos[2]);
  if (rot) m.rotation.set(rot[0], rot[1], rot[2]);
  if (scl) m.scale.set(scl[0], scl[1], scl[2]);
  parent.add(m);
  return m;
}
function group(parent, pos) {
  const g = new T.Group();
  if (pos) g.position.set(pos[0], pos[1], pos[2]);
  parent.add(g);
  return g;
}

/* ---------------- 共用骨架部件 ---------------- */
/* 手臂：side=-1 画面左 / +1 画面右；返回 {shoulder, elbow, hand}，默认自然下垂 */
function addArm(ctx, torso, side, o) {
  const U = o.U;
  const sh = group(torso, [side * o.x, o.y, 0]);
  const upLen = o.up, foreLen = o.fore, r1 = o.r1, r2 = o.r2;
  // 肩头圆帽
  add(sh, U.sphere, o.matCap || o.matUpper, [0, 0, 0], null, [r1 * 1.34, r1 * 1.22, r1 * 1.28]);
  // 上臂
  const upper = regG(ctx, new T.CapsuleGeometry(r1, Math.max(0.02, upLen), 6, 14));
  add(sh, upper, o.matUpper, [0, -(r1 * 0.5 + upLen * 0.5), 0]);
  // 肘
  const el = group(sh, [0, -(r1 * 0.5 + upLen + r1 * 0.25), 0]);
  add(el, U.sphere, o.matUpper, [0, 0, 0], null, [r2 * 1.16, r2 * 1.16, r2 * 1.16]);
  const fore = regG(ctx, new T.CapsuleGeometry(r2, Math.max(0.02, foreLen), 6, 14));
  add(el, fore, o.matFore || o.matUpper, [0, -(r2 * 0.4 + foreLen * 0.5), 0]);
  // 袖口 / 腕环
  if (o.matTrim) {
    const cuff = regG(ctx, new T.TorusGeometry(r2 * 1.12, r2 * 0.32, 8, 18));
    const cm = add(el, cuff, o.matTrim, [0, -(foreLen + r2 * 0.55), 0]);
    cm.rotation.x = Math.PI / 2;
  }
  // 手
  const hr = o.handR || r2 * 1.3;
  const hand = add(el, U.sphere, o.matHand, [0, -(foreLen + r2 * 0.55 + hr * 0.82), 0], null, [hr, hr, hr]);
  return { shoulder: sh, elbow: el, hand: hand, side: side };
}

/* 腿：hip 在 sway 根部（世界坐标），返回 {hip, knee, foot} */
function addLeg(ctx, root, side, o) {
  const U = o.U;
  const hip = group(root, [side * o.x, o.y, 0]);
  add(hip, U.sphere, o.matUpper, [0, 0, 0], null, [o.r1 * 1.2, o.r1 * 1.2, o.r1 * 1.2]);
  const thigh = regG(ctx, new T.CapsuleGeometry(o.r1, Math.max(0.02, o.thigh), 6, 14));
  add(hip, thigh, o.matUpper, [0, -(o.r1 * 0.45 + o.thigh * 0.5), 0]);
  const knee = group(hip, [0, -(o.r1 * 0.45 + o.thigh + o.r1 * 0.15), 0]);
  add(knee, U.sphere, o.matLower || o.matUpper, [0, 0, 0], null, [o.r2 * 1.1, o.r2 * 1.1, o.r2 * 1.1]);
  const shin = regG(ctx, new T.CapsuleGeometry(o.r2, Math.max(0.02, o.shin), 6, 14));
  add(knee, shin, o.matLower || o.matUpper, [0, -(o.r2 * 0.4 + o.shin * 0.5), 0]);
  if (o.matCuff) {
    const cuff = regG(ctx, new T.TorusGeometry(o.r2 * 1.08, o.r2 * 0.3, 8, 18));
    const cm = add(knee, cuff, o.matCuff, [0, -(o.r2 * 0.4 + o.shin * 0.72), 0]);
    cm.rotation.x = Math.PI / 2;
  }
  const fy = -(o.r2 * 0.4 + o.shin + o.r2 * 0.15 + o.footH * 0.42);
  const foot = add(knee, U.sphere, o.matFoot, [0, fy, o.footL * 0.16], null, [o.footW * 0.5, o.footH * 0.5, o.footL * 0.5]);
  return { hip: hip, knee: knee, foot: foot };
}

/* 头部/眼睛/嘴 的通用封装：face 里的 mesh 以 scale 做表情 */
function makeFace(eyeL, eyeR, mouth, mouthOpen, baseSmile) {
  return {
    eyeL: eyeL, eyeR: eyeR, mouth: mouth,
    eyeBase: eyeL ? { x: eyeL.scale.x, y: eyeL.scale.y, z: eyeL.scale.z } : null,
    mouthBase: mouth ? { x: mouth.scale.x, y: mouth.scale.y, z: mouth.scale.z } : null,
    mouthOpen: mouthOpen || 3.0,
    baseSmile: baseSmile || 1.0,
  };
}

/* 在头球正面求 z（头像半径 R，位于 x,y 处的球面 z） */
function faceZ(R, x, y) {
  return Math.sqrt(Math.max(0.0004, R * R - x * x - y * y));
}

/* ---------------- 角色 1：小智 · 全息机甲（全身） ---------------- */
function buildRobot(ctx, opt) {
  const c1 = opt.theme.c1, c2 = opt.theme.c2;
  const U = { sphere: regG(ctx, new T.SphereGeometry(1, 26, 18)) };
  const M = {
    body: pbr(ctx, 0xe9f4ff, { roughness: 0.32, metalness: 0.18 }),
    body2: pbr(ctx, 0xa9c8ea, { roughness: 0.38, metalness: 0.24 }),
    dark: pbr(ctx, 0x0c1830, { roughness: 0.24, metalness: 0.42 }),
    trim: glow(ctx, c1, { emissiveIntensity: 1.15 }),
    trim2: glow(ctx, c2, { emissiveIntensity: 0.95 }),
    eye: glow(ctx, 0xdffcff, { emissiveIntensity: 1.7 }),
  };
  ctx.themeMats.push({ mat: M.trim, role: 1 }, { mat: M.trim2, role: 2 });

  const sway = new T.Group();
  const legL = addLeg(ctx, sway, -1, {
    U, x: 0.16, y: 0.965, r1: 0.108, r2: 0.098, thigh: 0.28, shin: 0.25,
    footW: 0.27, footH: 0.17, footL: 0.45, matUpper: M.body2, matLower: M.body, matFoot: M.dark,
  });
  const legR = addLeg(ctx, sway, 1, {
    U, x: 0.16, y: 0.965, r1: 0.108, r2: 0.098, thigh: 0.28, shin: 0.25,
    footW: 0.27, footH: 0.17, footL: 0.45, matUpper: M.body2, matLower: M.body, matFoot: M.dark,
  });

  const torso = group(sway, [0, 0.965, 0]);
  // 腰胯
  add(torso, U.sphere, M.body2, [0, 0.03, 0], null, [0.215, 0.15, 0.17]);
  // 胸甲
  add(torso, U.sphere, M.body, [0, 0.30, 0], null, [0.285, 0.305, 0.215]);
  // 胸甲分缝与腰带
  const belt = add(torso, regG(ctx, new T.TorusGeometry(0.205, 0.028, 10, 30)), M.body2, [0, 0.075, 0]);
  belt.rotation.x = Math.PI / 2; belt.scale.set(1, 1, 0.82);
  // 胸口能量核心
  const coreRing = add(torso, regG(ctx, new T.TorusGeometry(0.085, 0.02, 10, 28)), M.trim2, [0, 0.335, 0.205]);
  const core = add(torso, U.sphere, M.trim, [0, 0.335, 0.20], null, [0.066, 0.066, 0.035]);
  // 肩甲
  add(torso, U.sphere, M.body2, [-0.305, 0.425, 0], null, [0.115, 0.095, 0.115]);
  add(torso, U.sphere, M.body2, [0.305, 0.425, 0], null, [0.115, 0.095, 0.115]);

  const armL = addArm(ctx, torso, -1, {
    U, x: 0.30, y: 0.41, r1: 0.082, r2: 0.072, up: 0.25, fore: 0.22, handR: 0.098,
    matUpper: M.body, matFore: M.body, matCap: M.body2, matTrim: M.trim2, matHand: M.body2,
  });
  const armR = addArm(ctx, torso, 1, {
    U, x: 0.30, y: 0.41, r1: 0.082, r2: 0.072, up: 0.25, fore: 0.22, handR: 0.098,
    matUpper: M.body, matFore: M.body, matCap: M.body2, matTrim: M.trim2, matHand: M.body2,
  });

  // 头
  const headPivot = group(torso, [0, 0.47, 0]);
  add(headPivot, regG(ctx, new T.CylinderGeometry(0.075, 0.09, 0.12, 14)), M.body2, [0, 0.06, 0]);
  const head = group(headPivot, [0, 0.24, 0]);
  add(head, U.sphere, M.body, [0, 0, 0], null, [0.365, 0.315, 0.335]);
  // 面罩
  add(head, U.sphere, M.dark, [0, 0.012, 0.235], null, [0.262, 0.182, 0.135]);
  // 眼睛（发光）
  const eyeL = add(head, U.sphere, M.eye, [-0.098, 0.04, 0.343], null, [0.05, 0.066, 0.026]);
  const eyeR = add(head, U.sphere, M.eye, [0.098, 0.04, 0.343], null, [0.05, 0.066, 0.026]);
  // 嘴（发光短条，随 amp 张开）
  const mouth = add(head, U.sphere, M.eye, [0, -0.078, 0.352], null, [0.055, 0.017, 0.018]);
  // 腮红小灯
  add(head, U.sphere, M.trim2, [-0.185, -0.035, 0.288], null, [0.034, 0.022, 0.012]);
  add(head, U.sphere, M.trim2, [0.185, -0.035, 0.288], null, [0.034, 0.022, 0.012]);
  // 耳罩
  const podL = add(head, regG(ctx, new T.CylinderGeometry(0.072, 0.072, 0.07, 18)), M.body2, [-0.352, 0, 0], [0, 0, Math.PI / 2]);
  const podR = add(head, regG(ctx, new T.CylinderGeometry(0.072, 0.072, 0.07, 18)), M.body2, [0.352, 0, 0], [0, 0, Math.PI / 2]);
  add(podL, regG(ctx, new T.TorusGeometry(0.062, 0.016, 8, 20)), M.trim, [-0.035, 0, 0], [0, Math.PI / 2, 0]);
  add(podR, regG(ctx, new T.TorusGeometry(0.062, 0.016, 8, 20)), M.trim, [0.035, 0, 0], [0, Math.PI / 2, 0]);
  // 天线
  add(head, regG(ctx, new T.CylinderGeometry(0.016, 0.022, 0.16, 10)), M.body2, [0, 0.40, 0]);
  const antennaBall = add(head, U.sphere, M.trim, [0, 0.50, 0], null, [0.06, 0.06, 0.06]);

  return {
    id: 'robot', sway: sway, torso: torso, headPivot: headPivot, head: head,
    armL: armL, armR: armR, legL: legL, legR: legR,
    face: makeFace(eyeL, eyeR, mouth, 3.4),
    anim: { orb: [{ obj: antennaBall, axis: 's', base: 0.06, amp: 0.16 }], core: core, ring: coreRing },
    ringScale: 1, height: 2.15, ctx: ctx,
  };
}

/* ---------------- 角色 2：喵酱 · 猫耳歌姬（全身） ---------------- */
function buildCat(ctx, opt) {
  const c1 = opt.theme.c1;
  const U = { sphere: regG(ctx, new T.SphereGeometry(1, 26, 18)) };
  const M = {
    skin: pbr(ctx, 0xffe0d0, { roughness: 0.55, metalness: 0.0 }),
    hair: pbr(ctx, 0xf9a8d4, { roughness: 0.42, metalness: 0.05 }),
    hair2: pbr(ctx, 0xc084fc, { roughness: 0.42, metalness: 0.05 }),
    outfit: pbr(ctx, 0xf25fa8, { roughness: 0.4, metalness: 0.08 }),
    trim: pbr(ctx, 0xfff5fb, { roughness: 0.5, metalness: 0.02 }),
    boot: pbr(ctx, 0x7c3aed, { roughness: 0.35, metalness: 0.12 }),
    eye: pbr(ctx, 0x3b2560, { roughness: 0.15, metalness: 0.1, emissive: 0x5b21b6, emissiveIntensity: 0.35 }),
    white: glow(ctx, 0xffffff, { emissiveIntensity: 0.85 }),
    mouthM: pbr(ctx, 0xb0446a, { roughness: 0.5 }),
    blush: basic(ctx, 0xff9db4, { transparent: true, opacity: 0.55 }),
    earInner: pbr(ctx, 0xffc2dd, { roughness: 0.6 }),
  };

  const sway = new T.Group();
  const legL = addLeg(ctx, sway, -1, {
    U, x: 0.125, y: 0.965, r1: 0.088, r2: 0.076, thigh: 0.3, shin: 0.27,
    footW: 0.21, footH: 0.15, footL: 0.34, matUpper: M.skin, matLower: M.boot, matFoot: M.boot, matCuff: M.trim,
  });
  const legR = addLeg(ctx, sway, 1, {
    U, x: 0.125, y: 0.965, r1: 0.088, r2: 0.076, thigh: 0.3, shin: 0.27,
    footW: 0.21, footH: 0.15, footL: 0.34, matUpper: M.skin, matLower: M.boot, matFoot: M.boot, matCuff: M.trim,
  });

  const torso = group(sway, [0, 0.965, 0]);
  // 短裙（可随节拍轻摆）
  const skirt = group(torso, [0, 0.02, 0]);
  add(skirt, regG(ctx, new T.ConeGeometry(0.335, 0.4, 30, 1, true)), regM(ctx, new T.MeshStandardMaterial({
    color: 0xf25fa8, roughness: 0.42, side: T.DoubleSide, emissive: 0x7a184a, emissiveIntensity: 0.28,
  })), [0, -0.07, 0]);
  const hem = add(skirt, regG(ctx, new T.TorusGeometry(0.322, 0.018, 8, 34)), M.trim, [0, -0.265, 0]);
  hem.rotation.x = Math.PI / 2;
  // 腰
  add(torso, U.sphere, M.outfit, [0, 0.09, 0], null, [0.185, 0.13, 0.15]);
  // 上衣
  add(torso, U.sphere, M.outfit, [0, 0.31, 0], null, [0.2, 0.235, 0.16]);
  // 白色领口 + 蝴蝶结
  add(torso, regG(ctx, new T.TorusGeometry(0.115, 0.032, 10, 26)), M.trim, [0, 0.475, 0.01]);
  const bow = group(torso, [0, 0.43, 0.155]);
  add(bow, U.sphere, M.trim, [-0.055, 0, 0], [0, 0, 0.35], [0.062, 0.045, 0.03]);
  add(bow, U.sphere, M.trim, [0.055, 0, 0], [0, 0, -0.35], [0.062, 0.045, 0.03]);
  add(bow, U.sphere, M.outfit, [0, 0, 0.018], null, [0.028, 0.03, 0.028]);

  const armL = addArm(ctx, torso, -1, {
    U, x: 0.215, y: 0.415, r1: 0.066, r2: 0.058, up: 0.24, fore: 0.22, handR: 0.086,
    matUpper: M.skin, matFore: M.trim, matCap: M.outfit, matTrim: M.outfit, matHand: M.skin,
  });
  const armR = addArm(ctx, torso, 1, {
    U, x: 0.215, y: 0.415, r1: 0.066, r2: 0.058, up: 0.24, fore: 0.22, handR: 0.086,
    matUpper: M.skin, matFore: M.trim, matCap: M.outfit, matTrim: M.outfit, matHand: M.skin,
  });
  // 蓬蓬袖
  add(armL.shoulder, U.sphere, M.outfit, [0, -0.02, 0], null, [0.10, 0.10, 0.10]);
  add(armR.shoulder, U.sphere, M.outfit, [0, -0.02, 0], null, [0.10, 0.10, 0.10]);

  // 头
  const headPivot = group(torso, [0, 0.47, 0]);
  add(headPivot, regG(ctx, new T.CylinderGeometry(0.06, 0.07, 0.11, 12)), M.skin, [0, 0.05, 0]);
  const head = group(headPivot, [0, 0.255, 0]);
  const R = 0.33;
  add(head, U.sphere, M.skin, [0, 0, 0], null, [R, R * 0.95, R * 0.97]);
  // 头发：后发 + 刘海 + 鬓角
  add(head, U.sphere, M.hair, [0, 0.035, -0.075], null, [R * 1.08, R * 1.06, R * 1.06]);
  add(head, U.sphere, M.hair, [0, 0.205, 0.165], null, [R * 0.99, R * 0.48, R * 0.46]);
  add(head, U.sphere, M.hair, [-0.245, 0.06, 0.12], [0, 0, 0.2], [0.085, 0.23, 0.11]);
  add(head, U.sphere, M.hair, [0.245, 0.06, 0.12], [0, 0, -0.2], [0.085, 0.23, 0.11]);
  add(head, U.sphere, M.hair, [0, 0.16, -0.27], null, [0.24, 0.22, 0.14]);
  // 双马尾（pivot 在头两侧，可摆动）
  const tailL = group(head, [-0.30, 0.14, -0.06]);
  tailL.rotation.z = 0.42;
  add(tailL, regG(ctx, new T.CapsuleGeometry(0.078, 0.42, 8, 16)), M.hair, [0, -0.25, 0]);
  add(tailL, U.sphere, M.hair2, [0, -0.48, 0], null, [0.07, 0.10, 0.07]);
  add(tailL, regG(ctx, new T.TorusGeometry(0.07, 0.022, 8, 18)), M.trim, [0, -0.03, 0], [Math.PI / 2, 0, 0]);
  const tailR = group(head, [0.30, 0.14, -0.06]);
  tailR.rotation.z = -0.42;
  add(tailR, regG(ctx, new T.CapsuleGeometry(0.078, 0.42, 8, 16)), M.hair, [0, -0.25, 0]);
  add(tailR, U.sphere, M.hair2, [0, -0.48, 0], null, [0.07, 0.10, 0.07]);
  add(tailR, regG(ctx, new T.TorusGeometry(0.07, 0.022, 8, 18)), M.trim, [0, -0.03, 0], [Math.PI / 2, 0, 0]);
  // 猫耳
  const earL = group(head, [-0.215, 0.30, 0.0]);
  earL.rotation.z = 0.28;
  add(earL, regG(ctx, new T.ConeGeometry(0.115, 0.22, 18)), M.hair, [0, 0.06, 0]);
  add(earL, regG(ctx, new T.ConeGeometry(0.065, 0.13, 14)), M.earInner, [0, 0.045, 0.035]);
  const earR = group(head, [0.215, 0.30, 0.0]);
  earR.rotation.z = -0.28;
  add(earR, regG(ctx, new T.ConeGeometry(0.115, 0.22, 18)), M.hair, [0, 0.06, 0]);
  add(earR, regG(ctx, new T.ConeGeometry(0.065, 0.13, 14)), M.earInner, [0, 0.045, 0.035]);

  // 五官
  const ez = faceZ(R, 0.115, 0.03) * 0.97 + 0.012;
  const eyeL = add(head, U.sphere, M.eye, [-0.115, 0.03, ez], null, [0.054, 0.07, 0.026]);
  const eyeR = add(head, U.sphere, M.eye, [0.115, 0.03, ez], null, [0.054, 0.07, 0.026]);
  // 高光（不随表情缩放）
  add(head, U.sphere, M.white, [-0.132, 0.058, ez + 0.02], null, [0.018, 0.02, 0.01]);
  add(head, U.sphere, M.white, [0.098, 0.058, ez + 0.02], null, [0.018, 0.02, 0.01]);
  const mz = faceZ(R, 0, -0.085) * 0.97 + 0.014;
  const mouth = add(head, U.sphere, M.mouthM, [0, -0.088, mz], null, [0.046, 0.015, 0.018]);
  add(head, U.sphere, M.blush, [-0.195, -0.035, faceZ(R, 0.195, -0.035) * 0.95], null, [0.052, 0.028, 0.012]);
  add(head, U.sphere, M.blush, [0.195, -0.035, faceZ(R, 0.195, -0.035) * 0.95], null, [0.052, 0.028, 0.012]);

  // 猫尾（挂在腰后，可摆动）
  const tail = group(torso, [0, 0.0, -0.14]);
  const tailSegs = [[0, 0.0, -0.02, 0.062], [0, 0.03, -0.14, 0.058], [0, 0.12, -0.235, 0.054], [0, 0.24, -0.29, 0.05], [0, 0.36, -0.3, 0.046]];
  tailSegs.forEach((s, i) => {
    add(tail, regG(ctx, new T.CapsuleGeometry(s[3], 0.09, 6, 12)), i === tailSegs.length - 1 ? M.hair2 : M.hair,
      [s[0], s[1], s[2]], [0.55 + i * 0.16, 0, 0]);
  });

  return {
    id: 'cat', sway: sway, torso: torso, headPivot: headPivot, head: head,
    armL: armL, armR: armR, legL: legL, legR: legR,
    face: makeFace(eyeL, eyeR, mouth, 3.6),
    anim: { tail: tail, tailL: tailL, tailR: tailR, earL: earL, earR: earR, skirt: skirt },
    ringScale: 0.95, height: 2.12, ctx: ctx,
  };
}

/* ---------------- 角色 3：星仔 · 小宇航员（全身） ---------------- */
function buildAstro(ctx, opt) {
  const c1 = opt.theme.c1;
  const U = { sphere: regG(ctx, new T.SphereGeometry(1, 26, 18)) };
  const M = {
    suit: pbr(ctx, 0xf2f6ff, { roughness: 0.4, metalness: 0.08 }),
    suit2: pbr(ctx, 0xcbd8ec, { roughness: 0.42, metalness: 0.12 }),
    accent: pbr(ctx, 0xfbbf24, { roughness: 0.36, metalness: 0.18 }),
    dark: pbr(ctx, 0x1b2742, { roughness: 0.3, metalness: 0.3 }),
    skin: pbr(ctx, 0xffdfc9, { roughness: 0.55, metalness: 0.0 }),
    hair: pbr(ctx, 0x4a3728, { roughness: 0.6, metalness: 0.0 }),
    eye: pbr(ctx, 0x2a2238, { roughness: 0.15, metalness: 0.1, emissive: 0x1d4ed8, emissiveIntensity: 0.3 }),
    mouthM: pbr(ctx, 0xb05a52, { roughness: 0.5 }),
    glow: glow(ctx, c1, { emissiveIntensity: 1.2 }),
    glow2: glow(ctx, 0xfbbf24, { emissiveIntensity: 1.0 }),
    glass: regM(ctx, new T.MeshPhysicalMaterial({
      color: 0xbfe9ff, roughness: 0.05, metalness: 0.0, transparent: true, opacity: 0.2,
      side: T.DoubleSide, depthWrite: false, clearcoat: 1, clearcoatRoughness: 0.05,
    })),
  };
  ctx.themeMats.push({ mat: M.glow, role: 1 });

  const sway = new T.Group();
  const legL = addLeg(ctx, sway, -1, {
    U, x: 0.135, y: 0.955, r1: 0.098, r2: 0.09, thigh: 0.28, shin: 0.25,
    footW: 0.25, footH: 0.17, footL: 0.4, matUpper: M.suit, matLower: M.suit, matFoot: M.accent, matCuff: M.accent,
  });
  const legR = addLeg(ctx, sway, 1, {
    U, x: 0.135, y: 0.955, r1: 0.098, r2: 0.09, thigh: 0.28, shin: 0.25,
    footW: 0.25, footH: 0.17, footL: 0.4, matUpper: M.suit, matLower: M.suit, matFoot: M.accent, matCuff: M.accent,
  });

  const torso = group(sway, [0, 0.955, 0]);
  add(torso, U.sphere, M.suit, [0, 0.085, 0], null, [0.22, 0.16, 0.175]);
  add(torso, U.sphere, M.suit, [0, 0.31, 0], null, [0.245, 0.275, 0.2]);
  // 胸前控制盒
  add(torso, U.sphere, M.dark, [0, 0.33, 0.175], null, [0.13, 0.095, 0.05]);
  add(torso, U.sphere, M.glow, [-0.06, 0.35, 0.218], null, [0.022, 0.022, 0.012]);
  add(torso, U.sphere, M.glow2, [0, 0.35, 0.222], null, [0.022, 0.022, 0.012]);
  add(torso, U.sphere, glow(ctx, 0xf87171, { emissiveIntensity: 1.1 }), [0.06, 0.35, 0.218], null, [0.022, 0.022, 0.012]);
  add(torso, U.sphere, regG(ctx, new T.CapsuleGeometry(0.016, 0.05, 4, 8)), M.suit2, [0, 0.29, 0.216], [0, 0, Math.PI / 2], [1, 1, 1]);
  // 生命维持背包
  const pack = group(torso, [0, 0.32, -0.24]);
  add(pack, regG(ctx, new T.CapsuleGeometry(0.16, 0.26, 6, 16)), M.suit2, [0, 0, -0.02], null, [1.25, 1, 0.72]);
  add(pack, U.sphere, M.accent, [0, 0.16, 0], null, [0.07, 0.05, 0.07]);
  add(pack, U.sphere, glow(ctx, 0x60a5fa, { emissiveIntensity: 1.0 }), [-0.12, -0.12, 0.04], null, [0.03, 0.03, 0.02]);
  add(pack, U.sphere, M.glow2, [0.12, -0.12, 0.04], null, [0.03, 0.03, 0.02]);
  // 腰带
  const belt = add(torso, regG(ctx, new T.TorusGeometry(0.2, 0.03, 10, 30)), M.accent, [0, 0.1, 0]);
  belt.rotation.x = Math.PI / 2; belt.scale.set(1, 1, 0.85);

  const armL = addArm(ctx, torso, -1, {
    U, x: 0.262, y: 0.41, r1: 0.08, r2: 0.07, up: 0.24, fore: 0.21, handR: 0.098,
    matUpper: M.suit, matFore: M.suit, matCap: M.suit2, matTrim: M.accent, matHand: M.accent,
  });
  const armR = addArm(ctx, torso, 1, {
    U, x: 0.262, y: 0.41, r1: 0.08, r2: 0.07, up: 0.24, fore: 0.21, handR: 0.098,
    matUpper: M.suit, matFore: M.suit, matCap: M.suit2, matTrim: M.accent, matHand: M.accent,
  });

  // 头（脸 + 透明头盔）
  const headPivot = group(torso, [0, 0.47, 0]);
  add(headPivot, regG(ctx, new T.CylinderGeometry(0.08, 0.095, 0.1, 14)), M.suit2, [0, 0.045, 0]);
  const head = group(headPivot, [0, 0.25, 0]);
  const R = 0.30;
  add(head, U.sphere, M.skin, [0, 0, 0], null, [R, R * 0.95, R * 0.94]);
  // 头发
  add(head, U.sphere, M.hair, [0, 0.06, -0.05], null, [R * 1.05, R * 0.98, R * 0.98]);
  add(head, U.sphere, M.hair, [0, 0.19, 0.13], [0.25, 0, 0], [R * 0.92, R * 0.42, R * 0.5]);
  // 五官
  const ez = faceZ(R, 0.105, 0.025) * 0.95 + 0.012;
  const eyeL = add(head, U.sphere, M.eye, [-0.105, 0.025, ez], null, [0.048, 0.062, 0.024]);
  const eyeR = add(head, U.sphere, M.eye, [0.105, 0.025, ez], null, [0.048, 0.062, 0.024]);
  add(head, U.sphere, M.glow, [-0.12, 0.05, ez + 0.018], null, [0.016, 0.018, 0.008]);
  add(head, U.sphere, M.glow, [0.09, 0.05, ez + 0.018], null, [0.016, 0.018, 0.008]);
  const mz = faceZ(R, 0, -0.08) * 0.95 + 0.012;
  const mouth = add(head, U.sphere, M.mouthM, [0, -0.082, mz], null, [0.044, 0.015, 0.016]);
  // 头盔
  add(head, regG(ctx, new T.SphereGeometry(0.42, 30, 22)), M.glass, [0, 0.02, 0.01]);
  const helmRing = add(headPivot, regG(ctx, new T.TorusGeometry(0.29, 0.05, 12, 32)), M.accent, [0, 0.09, 0]);
  helmRing.rotation.x = Math.PI / 2;
  // 头盔侧天线 + 信号灯
  add(head, regG(ctx, new T.CylinderGeometry(0.014, 0.018, 0.16, 8)), M.suit2, [0.34, 0.28, -0.05], [0, 0, -0.5]);
  const beacon = add(head, U.sphere, M.glow, [0.40, 0.36, -0.05], null, [0.045, 0.045, 0.045]);

  return {
    id: 'astro', sway: sway, torso: torso, headPivot: headPivot, head: head,
    armL: armL, armR: armR, legL: legL, legR: legR,
    face: makeFace(eyeL, eyeR, mouth, 3.4),
    anim: { orb: [{ obj: beacon, axis: 's', base: 0.045, amp: 0.2 }], pack: pack },
    ringScale: 1, height: 2.2, ctx: ctx,
  };
}

/* ---------------- 角色 4：团团 · 团子精灵（全身） ---------------- */
function buildBun(ctx, opt) {
  const c1 = opt.theme.c1;
  const U = { sphere: regG(ctx, new T.SphereGeometry(1, 28, 20)) };
  const M = {
    body: pbr(ctx, 0xfff5fa, { roughness: 0.5, metalness: 0.02 }),
    belly: pbr(ctx, 0xffffff, { roughness: 0.55, metalness: 0.0 }),
    pink: pbr(ctx, 0xffc9de, { roughness: 0.5, metalness: 0.02 }),
    leaf: pbr(ctx, 0x34d399, { roughness: 0.4, metalness: 0.05, emissive: 0x0f766e, emissiveIntensity: 0.35 }),
    leaf2: pbr(ctx, 0x6ee7b7, { roughness: 0.4, metalness: 0.05, emissive: 0x0f766e, emissiveIntensity: 0.25 }),
    eye: pbr(ctx, 0x3b2a4a, { roughness: 0.15, metalness: 0.1, emissive: 0x6d28d9, emissiveIntensity: 0.25 }),
    white: glow(ctx, 0xffffff, { emissiveIntensity: 0.9 }),
    mouthM: pbr(ctx, 0xc0567a, { roughness: 0.5 }),
    blush: basic(ctx, 0xffa3b8, { transparent: true, opacity: 0.6 }),
  };

  const sway = new T.Group();
  // 小短腿
  const legL = group(sway, [-0.19, 0.2, 0]);
  add(legL, regG(ctx, new T.CapsuleGeometry(0.062, 0.06, 5, 12)), M.body, [0, 0.0, 0]);
  const footL = add(legL, U.sphere, M.pink, [0, -0.11, 0.05], null, [0.1, 0.07, 0.14]);
  const legR = group(sway, [0.19, 0.2, 0]);
  add(legR, regG(ctx, new T.CapsuleGeometry(0.062, 0.06, 5, 12)), M.body, [0, 0.0, 0]);
  const footR = add(legR, U.sphere, M.pink, [0, -0.11, 0.05], null, [0.1, 0.07, 0.14]);

  // 圆滚滚的身体
  const torso = group(sway, [0, 0.0, 0]);
  const body = add(torso, U.sphere, M.body, [0, 0.66, 0], null, [0.47, 0.45, 0.43]);
  // 肚皮
  add(torso, U.sphere, M.belly, [0, 0.58, 0.30], null, [0.31, 0.28, 0.16]);
  // 小短手（在身体两侧，挂 pivot 方便做动作）
  const armL = { side: -1 };
  armL.shoulder = group(torso, [-0.44, 0.7, 0.02]);
  add(armL.shoulder, U.sphere, M.body, [0, 0, 0], null, [0.085, 0.085, 0.085]);
  add(armL.shoulder, regG(ctx, new T.CapsuleGeometry(0.058, 0.14, 6, 12)), M.body, [0, -0.12, 0], [0, 0, -0.25]);
  armL.elbow = group(armL.shoulder, [0, -0.22, 0]);
  armL.hand = add(armL.elbow, U.sphere, M.pink, [0, 0, 0], null, [0.062, 0.062, 0.062]);
  const armR = { side: 1 };
  armR.shoulder = group(torso, [0.44, 0.7, 0.02]);
  add(armR.shoulder, U.sphere, M.body, [0, 0, 0], null, [0.085, 0.085, 0.085]);
  add(armR.shoulder, regG(ctx, new T.CapsuleGeometry(0.058, 0.14, 6, 12)), M.body, [0, -0.12, 0], [0, 0, 0.25]);
  armR.elbow = group(armR.shoulder, [0, -0.22, 0]);
  armR.hand = add(armR.elbow, U.sphere, M.pink, [0, 0, 0], null, [0.062, 0.062, 0.062]);

  // 头 = 身体上部（共用大圆），五官直接贴在身体正面
  const headPivot = group(torso, [0, 0.74, 0]);
  const head = group(headPivot, [0, 0.08, 0]);
  // 眼睛
  const eyeZ = 0.395;
  const eyeL = add(head, U.sphere, M.eye, [-0.155, 0.06, eyeZ], null, [0.048, 0.064, 0.026]);
  const eyeR = add(head, U.sphere, M.eye, [0.155, 0.06, eyeZ], null, [0.048, 0.064, 0.026]);
  add(head, U.sphere, M.white, [-0.17, 0.085, eyeZ + 0.02], null, [0.017, 0.02, 0.01]);
  add(head, U.sphere, M.white, [0.14, 0.085, eyeZ + 0.02], null, [0.017, 0.02, 0.01]);
  // 嘴
  const mouth = add(head, U.sphere, M.mouthM, [0, -0.07, 0.412], null, [0.048, 0.017, 0.018]);
  // 腮红
  add(head, U.sphere, M.blush, [-0.27, -0.02, 0.335], [0, 0.55, 0], [0.06, 0.034, 0.012]);
  add(head, U.sphere, M.blush, [0.27, -0.02, 0.335], [0, -0.55, 0], [0.06, 0.034, 0.012]);
  // 头顶小叶子
  const leaf = group(headPivot, [0, 0.48, -0.02]);
  add(leaf, regG(ctx, new T.CylinderGeometry(0.022, 0.03, 0.12, 8)), M.leaf, [0, 0.05, 0]);
  add(leaf, U.sphere, M.leaf, [0.095, 0.15, 0], [0, 0, 0.5], [0.115, 0.035, 0.065]);
  add(leaf, U.sphere, M.leaf2, [-0.085, 0.125, 0], [0, 0, -0.55], [0.095, 0.03, 0.055]);

  return {
    id: 'bun', sway: sway, torso: torso, headPivot: headPivot, head: head,
    armL: armL, armR: armR,
    legL: { hip: legL, knee: { rotation: { x: 0 } }, foot: footL },
    legR: { hip: legR, knee: { rotation: { x: 0 } }, foot: footR },
    face: makeFace(eyeL, eyeR, mouth, 3.6),
    anim: { leaf: leaf },
    ringScale: 0.78, height: 1.34, ctx: ctx,
  };
}

/* ---------------- 角色 5：照片 → 全身 3D 人形 ---------------- */
function makePlaceholderFace() {
  const c = document.createElement('canvas');
  c.width = c.height = 512;
  const g = c.getContext('2d');
  g.clearRect(0, 0, 512, 512);
  const grd = g.createRadialGradient(256, 220, 30, 256, 256, 250);
  grd.addColorStop(0, '#ffe7d6');
  grd.addColorStop(0.62, '#f7c9b4');
  grd.addColorStop(1, '#e8a58f');
  g.fillStyle = grd;
  g.beginPath(); g.arc(256, 256, 244, 0, Math.PI * 2); g.fill();
  g.fillStyle = 'rgba(60,40,70,.82)';
  // 发型剪影
  g.beginPath(); g.arc(256, 214, 196, Math.PI, Math.PI * 2); g.fill();
  g.fillStyle = 'rgba(255,255,255,.92)';
  g.font = '700 84px system-ui, sans-serif';
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText('+ 照片', 256, 300);
  g.font = '500 34px system-ui, sans-serif';
  g.fillStyle = 'rgba(255,255,255,.72)';
  g.fillText('上传后生成全身 3D', 256, 386);
  return c;
}

function buildPhoto(ctx, opt) {
  const U = { sphere: regG(ctx, new T.SphereGeometry(1, 28, 20)) };
  const pal = Object.assign({
    hair: '#4b3a52', skin: '#ffdcc8', outfit: '#4f7cf7', outfit2: '#3b62d6',
    pants: '#27324d', shoes: '#f1f5ff', accent: opt.theme.c1,
  }, opt.photo && opt.photo.palette ? opt.photo.palette : {});
  const M = {
    skin: pbr(ctx, pal.skin, { roughness: 0.55, metalness: 0.0 }),
    hair: pbr(ctx, pal.hair, { roughness: 0.46, metalness: 0.06 }),
    outfit: pbr(ctx, pal.outfit, { roughness: 0.5, metalness: 0.04 }),
    outfit2: pbr(ctx, pal.outfit2, { roughness: 0.5, metalness: 0.04 }),
    pants: pbr(ctx, pal.pants, { roughness: 0.55, metalness: 0.04 }),
    shoes: pbr(ctx, pal.shoes, { roughness: 0.4, metalness: 0.08 }),
    eye: pbr(ctx, 0x2b2140, { roughness: 0.2 }),
    mouthM: pbr(ctx, 0xb0566a, { roughness: 0.5 }),
    glow: glow(ctx, 0xffffff, { emissiveIntensity: 1.25 }),
    string: pbr(ctx, 0xffffff, { roughness: 0.6 }),
  };
  ctx.themeMats.push({ mat: M.glow, role: 1 });

  const sway = new T.Group();
  const legL = addLeg(ctx, sway, -1, {
    U, x: 0.13, y: 0.965, r1: 0.095, r2: 0.084, thigh: 0.3, shin: 0.27,
    footW: 0.23, footH: 0.15, footL: 0.38, matUpper: M.pants, matLower: M.pants, matFoot: M.shoes,
  });
  const legR = addLeg(ctx, sway, 1, {
    U, x: 0.13, y: 0.965, r1: 0.095, r2: 0.084, thigh: 0.3, shin: 0.27,
    footW: 0.23, footH: 0.15, footL: 0.38, matUpper: M.pants, matLower: M.pants, matFoot: M.shoes,
  });

  const torso = group(sway, [0, 0.965, 0]);
  add(torso, U.sphere, M.pants, [0, 0.04, 0], null, [0.2, 0.15, 0.165]);
  // 卫衣
  add(torso, U.sphere, M.outfit, [0, 0.3, 0], null, [0.245, 0.275, 0.195]);
  // 帽兜
  add(torso, U.sphere, M.outfit2, [0, 0.47, -0.115], [0.25, 0, 0], [0.2, 0.13, 0.14]);
  // 口袋 + 抽绳
  add(torso, U.sphere, M.outfit2, [0, 0.19, 0.152], null, [0.13, 0.075, 0.045]);
  add(torso, regG(ctx, new T.CylinderGeometry(0.011, 0.011, 0.13, 8)), M.string, [-0.055, 0.4, 0.19], [0.12, 0, 0.08]);
  add(torso, regG(ctx, new T.CylinderGeometry(0.011, 0.011, 0.13, 8)), M.string, [0.055, 0.4, 0.19], [0.12, 0, -0.08]);
  // 下摆
  const hem = add(torso, regG(ctx, new T.TorusGeometry(0.19, 0.026, 10, 28)), M.outfit2, [0, 0.085, 0]);
  hem.rotation.x = Math.PI / 2; hem.scale.set(1, 1, 0.82);

  const armL = addArm(ctx, torso, -1, {
    U, x: 0.255, y: 0.42, r1: 0.078, r2: 0.068, up: 0.25, fore: 0.22, handR: 0.088,
    matUpper: M.outfit, matFore: M.outfit, matCap: M.outfit2, matTrim: M.outfit2, matHand: M.skin,
  });
  const armR = addArm(ctx, torso, 1, {
    U, x: 0.255, y: 0.42, r1: 0.078, r2: 0.068, up: 0.25, fore: 0.22, handR: 0.088,
    matUpper: M.outfit, matFore: M.outfit, matCap: M.outfit2, matTrim: M.outfit2, matHand: M.skin,
  });

  // 头：肤色球 + 头发 + 照片贴片（球冠） + 发光小嘴
  const headPivot = group(torso, [0, 0.47, 0]);
  add(headPivot, regG(ctx, new T.CylinderGeometry(0.062, 0.075, 0.11, 12)), M.skin, [0, 0.055, 0]);
  const head = group(headPivot, [0, 0.25, 0]);
  const R = 0.335;
  add(head, U.sphere, M.skin, [0, 0, 0], null, [R, R * 0.98, R * 0.97]);
  // 头发
  add(head, U.sphere, M.hair, [0, 0.045, -0.07], null, [R * 1.07, R * 1.05, R * 1.04]);
  add(head, U.sphere, M.hair, [0, 0.215, 0.155], null, [R * 0.99, R * 0.46, R * 0.46]);
  add(head, U.sphere, M.hair, [-0.25, 0.05, 0.1], [0, 0, 0.16], [0.08, 0.23, 0.11]);
  add(head, U.sphere, M.hair, [0.25, 0.05, 0.1], [0, 0, -0.16], [0.08, 0.23, 0.11]);
  // 照片贴片（球冠）：front(+z) 在 phi = PI/2
  const faceCanvas = (opt.photo && opt.photo.faceCanvas) || makePlaceholderFace();
  const faceTex = new T.CanvasTexture(faceCanvas);
  faceTex.colorSpace = T.SRGBColorSpace;
  faceTex.anisotropy = 4;
  ctx.texs.push(faceTex);
  const capGeo = regG(ctx, new T.SphereGeometry(1, 40, 28, Math.PI / 2 - 0.64, 1.28, Math.PI / 2 - 0.64, 1.28));
  const capMat = regM(ctx, new T.MeshStandardMaterial({
    map: faceTex, transparent: true, alphaTest: 0.03, roughness: 0.5, metalness: 0.0,
    emissive: 0xffffff, emissiveMap: faceTex, emissiveIntensity: 0.22,
    polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1, side: T.FrontSide,
  }));
  const cap = add(head, capGeo, capMat, [0, 0, 0], null, [R * 1.018, R * 1.018, R * 1.018]);
  cap.renderOrder = 2;
  // 发光小嘴（叠加在照片下半部，随说话/唱歌张合）
  const mouth = add(head, U.sphere, M.glow, [0, -0.075, R * 0.99], null, [0.05, 0.016, 0.022]);
  mouth.renderOrder = 3;
  // 耳侧小光环（全息感）
  const halo = add(head, regG(ctx, new T.TorusGeometry(0.07, 0.014, 8, 22)), M.glow, [0, 0, -R * 0.9], [0, 0, 0]);

  return {
    id: 'photo', sway: sway, torso: torso, headPivot: headPivot, head: head,
    armL: armL, armR: armR, legL: legL, legR: legR,
    face: makeFace(null, null, mouth, 4.2),  // 照片角色只驱动发光小嘴
    anim: { halo: halo },
    ringScale: 0.95, height: 2.12, ctx: ctx,
  };
}

const BUILDERS = { robot: buildRobot, cat: buildCat, astro: buildAstro, bun: buildBun, photo: buildPhoto };

/* ---------------- 放歌道具：手持话筒（只在 singing 时出现） ----------------
   u = 话筒尺寸单位（按角色手掌大小缩放）；group 挂在持麦手的肘部、握柄穿过手心，
   网头朝局部 -Y（沿前臂方向伸出去）→ 抬手弯肘时网头正好到嘴边。 */
function makeMic(ctx, u, theme) {
  const g = new T.Group();
  const U = ctx.sphere || (ctx.sphere = regG(ctx, new T.SphereGeometry(1, 22, 16)));
  const handleMat = regM(ctx, new T.MeshStandardMaterial({ color: 0x1d2330, roughness: 0.34, metalness: 0.62 }));
  const silverMat = regM(ctx, new T.MeshStandardMaterial({ color: 0xe2e8f5, roughness: 0.22, metalness: 0.88 }));
  // 银色金属网头 + 主题色自发光：白脸 / 深色场景上都看得清
  const grilleMat = regM(ctx, new T.MeshStandardMaterial({
    color: 0xb4bfd6, roughness: 0.3, metalness: 0.68,
    emissive: new T.Color(theme.c1), emissiveIntensity: 0.34,
  }));
  grilleMat.userData.baseEmissive = 0.34;
  ctx.glowMats.push(grilleMat);
  ctx.themeMats.push({ mat: grilleMat, role: 1 });
  const glowMat = regM(ctx, new T.MeshStandardMaterial({
    color: new T.Color(theme.c2), emissive: new T.Color(theme.c2), emissiveIntensity: 1.5, roughness: 0.3, metalness: 0.1,
  }));
  ctx.themeMats.push({ mat: glowMat, role: 2 });

  // 握柄（胶囊：半径 u*0.50、中段长 u*3.6，上下各留圆头）
  add(g, regG(ctx, new T.CapsuleGeometry(u * 0.50, u * 3.6, 6, 16)), handleMat, [0, 0, 0]);
  // 尾盖银环 + 握柄中段银腰线
  add(g, regG(ctx, new T.TorusGeometry(u * 0.55, u * 0.15, 8, 22)), silverMat, [0, u * 2.28, 0], [Math.PI / 2, 0, 0]);
  add(g, regG(ctx, new T.TorusGeometry(u * 0.52, u * 0.11, 8, 22)), silverMat, [0, u * 0.55, 0], [Math.PI / 2, 0, 0]);
  // 柄-网头接口环（银色粗环）
  add(g, regG(ctx, new T.TorusGeometry(u * 0.74, u * 0.19, 8, 24)), silverMat, [0, -u * 2.16, 0], [Math.PI / 2, 0, 0]);
  // 网头
  const gy = -u * 3.55;
  add(g, U.sphere, grilleMat, [0, gy, 0], null, [u * 1.52, u * 1.74, u * 1.52]);
  // 网头银色格栅环 ×2 + 顶部小银帽
  add(g, regG(ctx, new T.TorusGeometry(u * 1.48, u * 0.105, 6, 28)), silverMat, [0, gy + u * 0.42, 0], [Math.PI / 2, 0, 0]);
  add(g, regG(ctx, new T.TorusGeometry(u * 1.34, u * 0.095, 6, 28)), silverMat, [0, gy - u * 0.58, 0], [Math.PI / 2, 0, 0]);
  // 网头外沿霓虹细环（比网头只大一点点，细细一圈）
  add(g, regG(ctx, new T.TorusGeometry(u * 1.585, u * 0.075, 8, 32)), glowMat, [0, gy - u * 0.05, 0], [Math.PI / 2, 0, 0]);
  const marker = new T.Object3D();
  marker.position.set(0, gy, 0);
  g.add(marker);
  g.visible = false;
  return { group: g, marker: marker, grilleR: u * 1.52, u: u, mats: { glow: glowMat, grille: grilleMat } };
}

/* 持麦姿态求解：肩(x,y,z)+肘(x,z) 五个角度做坐标下降，
   让网头停在嘴前偏下（正对嘴、不挡口型），同时约束肘在肩下、手不越过中线。 */
function fitMicPose(rig, holder) {
  const arm = rig.armR, mic = rig.mic;
  if (!arm || !arm.shoulder || !arm.elbow || !arm.hand || !mic || !rig.face || !rig.face.mouth) return null;
  const V = T.Vector3;
  // 1) 零点姿态下取目标点：嘴 + 头前方 gr*1.18 - 头下方 gr*1.12
  arm.shoulder.rotation.set(0, 0, 0);
  arm.elbow.rotation.set(0, 0, 0);
  holder.updateMatrixWorld(true);
  const head = rig.head || rig.headPivot || rig.torso;
  const mw = rig.face.mouth.getWorldPosition(new V());
  const hq = head.getWorldQuaternion(new T.Quaternion());
  const fwd = new V(0, 0, 1).applyQuaternion(hq);
  const upv = new V(0, 1, 0).applyQuaternion(hq);
  const gr = mic.grilleR;
  // 网头停在嘴角右下方、略靠前：像歌手侧持话筒，嘴（口型）露出来让人看得见
  const rtv = new V(1, 0, 0).applyQuaternion(hq);
  const target = mw.clone()
    .addScaledVector(fwd, gr * 0.95)
    .addScaledVector(upv, -gr * 1.22)
    .addScaledVector(rtv, gr * 1.02);
  // 宇航员戴玻璃头盔：话筒要停到头盔外侧（嘴的右前方），不能缩到领圈上
  if (rig.id === 'astro') {
    target.copy(mw).addScaledVector(fwd, gr * 1.55).addScaledVector(upv, -gr * 0.5).addScaledVector(rtv, gr * 0.86);
  }
  // 团子胳膊短、肩在身体两侧：话筒停在嘴角右侧一点（略低、略靠前），才够得着且不穿进圆身体
  if (rig.id === 'bun') { target.set(mw.x + 0.2, mw.y - 0.12, mw.z + 0.085); }
  const shW = arm.shoulder.getWorldPosition(new V());
  const gw = new V(), eW = new V(), hW = new V();
  const lo = [-2.35, -1.15, -0.95, -2.75, -1.15];
  const hi = [0.35, 1.15, 0.95, 0.25, 1.15];
  function cost(x) {
    arm.shoulder.rotation.set(x[0], x[1], x[2]);
    arm.elbow.rotation.set(x[3], 0, x[4]);
    holder.updateMatrixWorld(true);
    mic.marker.getWorldPosition(gw);
    arm.elbow.getWorldPosition(eW);
    arm.hand.getWorldPosition(hW);
    let c = gw.distanceToSquared(target);
    const ey = eW.y - shW.y;                       // 肘别高过肩
    if (ey > -0.02) c += 2.2 * (ey + 0.02) * (ey + 0.02);
    if (hW.x < 0.035) c += 1.6 * (0.035 - hW.x) * (0.035 - hW.x);   // 右手持麦，手在中线右侧
    if (eW.z < -0.08) c += 1.2 * (eW.z + 0.08) * (eW.z + 0.08);
    c += 0.0002 * (x[0] * x[0] + x[1] * x[1] + x[2] * x[2] + x[3] * x[3] + x[4] * x[4]);   // 偏好小角度
    return c;
  }
  const seeds = [[-0.85, 0, -0.15, -2.0, 0], [-1.1, 0.2, 0.2, -1.7, 0.2], [-0.5, -0.2, -0.4, -2.3, -0.2]];
  let bestX = seeds[0].slice(), bestC = Infinity;
  for (const sd of seeds) {
    let xs = sd.slice();
    let cs = cost(xs);
    for (const step of [0.55, 0.28, 0.14, 0.07, 0.035, 0.016, 0.008]) {
      for (let it = 0; it < 2; it++) {
        for (let i = 0; i < 5; i++) {
          for (let d = -1; d <= 1; d += 2) {
            const ys = xs.slice();
            ys[i] = clamp(ys[i] + d * step, lo[i], hi[i]);
            if (ys[i] === xs[i]) continue;
            const c2 = cost(ys);
            if (c2 < cs - 1e-9) { cs = c2; xs = ys; }
          }
        }
      }
    }
    if (cs < bestC) { bestC = cs; bestX = xs; }
  }
  cost(bestX);
  mic.marker.getWorldPosition(gw);
  const err = gw.distanceTo(target);
  arm.shoulder.rotation.set(BASE_POSE.aRsx, BASE_POSE.aRsy, BASE_POSE.aRsz);
  arm.elbow.rotation.set(BASE_POSE.aRex, 0, BASE_POSE.aRRz);
  holder.updateMatrixWorld(true);
  return { sx: bestX[0], sy: bestX[1], sz: bestX[2], ex: bestX[3], ez: bestX[4], err: err };
}

/* ============================================================
   Controller
   ============================================================ */
function create(canvas, opts) {
  opts = opts || {};
  let renderer;
  try {
    renderer = new T.WebGLRenderer({ canvas: canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
  } catch (e) {
    return null;
  }
  renderer.setClearColor(0x000000, 0);
  renderer.outputColorSpace = T.SRGBColorSpace;
  renderer.toneMapping = T.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.08;

  const scene = new T.Scene();
  const camera = new T.PerspectiveCamera(31, 1, 0.1, 40);

  /* 灯光 */
  const hemi = new T.HemisphereLight(0xdfe9ff, 0x1a2340, 1.05);
  scene.add(hemi);
  const key = new T.DirectionalLight(0xffffff, 2.35);
  key.position.set(2.2, 3.6, 4.4);
  scene.add(key);
  const fill = new T.DirectionalLight(0xbcd7ff, 0.75);
  fill.position.set(-3.0, 1.6, 3.0);
  scene.add(fill);
  const rimL = new T.PointLight(0x5eead4, 16, 9, 2);
  rimL.position.set(-2.0, 2.0, -1.7);
  scene.add(rimL);
  const rimR = new T.PointLight(0x818cf8, 16, 9, 2);
  rimR.position.set(2.0, 2.3, -1.7);
  scene.add(rimR);

  /* 舞台：底座光环 + 光晕 + 浮尘 */
  const holder = new T.Group();      // 角色容器（可整体旋转）
  scene.add(holder);

  const fx = new T.Group();
  scene.add(fx);
  const ringMat = new T.MeshBasicMaterial({ color: 0x5eead4, transparent: true, opacity: 0.6, blending: T.AdditiveBlending, depthWrite: false, side: T.DoubleSide });
  const ring2Mat = new T.MeshBasicMaterial({ color: 0x818cf8, transparent: true, opacity: 0.28, blending: T.AdditiveBlending, depthWrite: false, side: T.DoubleSide });
  const ring = new T.Mesh(new T.RingGeometry(0.92, 0.965, 72), ringMat);
  ring.name = 'ring'; ring.rotation.x = -Math.PI / 2; ring.position.y = 0.006;
  fx.add(ring);
  const ring2 = new T.Mesh(new T.RingGeometry(1.16, 1.18, 72), ring2Mat);
  ring2.name = 'ring2'; ring2.rotation.x = -Math.PI / 2; ring2.position.y = 0.004;
  fx.add(ring2);
  const discMat = new T.MeshBasicMaterial({ color: 0x5eead4, transparent: true, opacity: 0.07, blending: T.AdditiveBlending, depthWrite: false, side: T.DoubleSide });
  const disc = new T.Mesh(new T.CircleGeometry(0.92, 56), discMat);
  disc.name = 'disc'; disc.rotation.x = -Math.PI / 2; disc.position.y = 0.002;
  fx.add(disc);

  // 背后光晕
  function makeAuraTex() {
    const c = document.createElement('canvas'); c.width = c.height = 256;
    const g = c.getContext('2d');
    const gr = g.createRadialGradient(128, 128, 0, 128, 128, 128);
    gr.addColorStop(0, 'rgba(255,255,255,.9)');
    gr.addColorStop(0.35, 'rgba(255,255,255,.34)');
    gr.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gr; g.fillRect(0, 0, 256, 256);
    return new T.CanvasTexture(c);
  }
  const auraTex = makeAuraTex();
  const auraMat = new T.SpriteMaterial({ map: auraTex, color: 0x5eead4, transparent: true, opacity: 0.3, blending: T.AdditiveBlending, depthWrite: false });
  const aura = new T.Sprite(auraMat);
  aura.name = 'aura';
  aura.scale.set(3.0, 3.0, 1);
  fx.add(aura);

  // 浮尘
  const DUST_N = 46;
  const dustPos = new Float32Array(DUST_N * 3);
  const dustSeed = new Float32Array(DUST_N * 2);
  for (let i = 0; i < DUST_N; i++) {
    const a = Math.random() * Math.PI * 2, r = 0.45 + Math.random() * 0.85;
    dustPos[i * 3] = Math.cos(a) * r;
    dustPos[i * 3 + 1] = 0.15 + Math.random() * 2.1;
    dustPos[i * 3 + 2] = Math.sin(a) * r * 0.7 - 0.15;
    dustSeed[i * 2] = 0.2 + Math.random() * 0.5;
    dustSeed[i * 2 + 1] = Math.random() * Math.PI * 2;
  }
  const dustGeo = new T.BufferGeometry();
  dustGeo.setAttribute('position', new T.BufferAttribute(dustPos, 3));
  const dustMat = new T.PointsMaterial({ color: 0x5eead4, size: 0.04, transparent: true, opacity: 0.7, blending: T.AdditiveBlending, depthWrite: false, sizeAttenuation: true });
  const dust = new T.Points(dustGeo, dustMat);
  dust.name = 'dust';
  fx.add(dust);

  /* ---------------- 放歌舞台（只在 singing 时显现） ---------------- */
  const stageG = new T.Group();
  stageG.visible = false;
  scene.add(stageG);
  const sg = { bars: [], feet: [], spots: [], sticks: [], c1: null, c2: null, hot: null };
  // 台面：光斑圆盘 + 外环 + 外圈细环
  const stDiscMat = new T.MeshBasicMaterial({ color: 0x5eead4, transparent: true, opacity: 0, blending: T.AdditiveBlending, depthWrite: false, side: T.DoubleSide });
  const stDisc = new T.Mesh(new T.CircleGeometry(1.24, 60), stDiscMat);
  stDisc.rotation.x = -Math.PI / 2; stDisc.position.y = 0.003;
  stageG.add(stDisc);
  const stRingMat = new T.MeshBasicMaterial({ color: 0x5eead4, transparent: true, opacity: 0, blending: T.AdditiveBlending, depthWrite: false, side: T.DoubleSide });
  const stRing = new T.Mesh(new T.RingGeometry(1.26, 1.35, 84), stRingMat);
  stRing.rotation.x = -Math.PI / 2; stRing.position.y = 0.005;
  stageG.add(stRing);
  const stRing2Mat = new T.MeshBasicMaterial({ color: 0x818cf8, transparent: true, opacity: 0, blending: T.AdditiveBlending, depthWrite: false, side: T.DoubleSide });
  const stRing2 = new T.Mesh(new T.RingGeometry(1.47, 1.50, 84), stRing2Mat);
  stRing2.rotation.x = -Math.PI / 2; stRing2.position.y = 0.004;
  stageG.add(stRing2);
  // 两束顶部聚光灯（圆锥从顶点向下张开）
  function makeSpot(ax, ay, az, color) {
    const h = 3.6;
    const geo = new T.ConeGeometry(0.82, h, 30, 1, true);
    geo.translate(0, -h / 2, 0);
    const mat = new T.MeshBasicMaterial({ color: color, transparent: true, opacity: 0, blending: T.AdditiveBlending, depthWrite: false, side: T.DoubleSide });
    const m = new T.Mesh(geo, mat);
    m.position.set(ax, ay, az);
    const dir = new T.Vector3(0, 1.0, 0).sub(m.position).normalize();
    m.quaternion.setFromUnitVectors(new T.Vector3(0, -1, 0), dir);
    stageG.add(m);
    return { mesh: m, mat: mat, geo: geo };
  }
  sg.spots.push(makeSpot(-1.25, 3.35, 0.9, 0x5eead4));
  sg.spots.push(makeSpot(1.25, 3.35, 0.9, 0x818cf8));
  // 背后 LED 灯柱（弧形 9 根，高度随拍律动）
  for (let i = 0; i < 9; i++) {
    const tt = (i - 4) / 4;
    const geo = new T.BoxGeometry(0.075, 1, 0.035);
    geo.translate(0, 0.5, 0);
    const mat = new T.MeshBasicMaterial({ color: i % 2 ? 0x818cf8 : 0x5eead4, transparent: true, opacity: 0, blending: T.AdditiveBlending, depthWrite: false });
    const m = new T.Mesh(geo, mat);
    m.position.set(tt * 1.78, 0.06, -1.18 - (1 - tt * tt) * 0.34);
    m.rotation.y = -tt * 0.55;
    m.scale.y = 0.02;
    stageG.add(m);
    sg.bars.push({ mesh: m, mat: mat, i: i, h: 1.55 + 0.7 * (1 - Math.abs(tt)), odd: i % 2 === 1 });
  }
  // 台前脚灯（7 颗跑马灯）
  for (let i = 0; i < 7; i++) {
    const a = -0.95 + i * (1.9 / 6), r = 1.42;
    const mat = new T.MeshBasicMaterial({ color: 0x5eead4, transparent: true, opacity: 0, blending: T.AdditiveBlending, depthWrite: false });
    const m = new T.Mesh(new T.SphereGeometry(0.048, 12, 10), mat);
    m.position.set(Math.sin(a) * r, 0.06, Math.cos(a) * r);
    stageG.add(m);
    sg.feet.push({ mesh: m, mat: mat, i: i });
  }
  // 台下观众荧光棒（两排点阵；只在放歌时显现，随拍左右挥动）
  // 位置按画布可见范围算过：前排 z=1.72 时可见半宽约 0.62、后排 z=1.22 约 0.72，15 根全落在画面里
  const stickGeo = new T.CapsuleGeometry(0.02, 0.115, 4, 8);
  for (let row = 0; row < 2; row++) {
    const n = row ? 8 : 7;
    for (let i = 0; i < n; i++) {
      const bx = (i - (n - 1) / 2) * (row ? 0.165 : 0.185);
      const by = row ? 0.50 : 0.44;
      const bz = row ? 1.22 : 1.72;
      const mat = new T.MeshBasicMaterial({ color: i % 2 ? 0x818cf8 : 0x5eead4, transparent: true, opacity: 0, blending: T.AdditiveBlending, depthWrite: false });
      const m = new T.Mesh(stickGeo, mat);
      m.position.set(bx, by, bz);
      m.rotation.z = i % 2 ? 0.26 : -0.26;
      m.rotation.x = row ? 0.10 : 0.16;
      stageG.add(m);
      sg.sticks.push({ mesh: m, mat: mat, i: i, row: row, bx: bx, by: by, rot: m.rotation.z, ph: i * 0.72 + row * 1.15 });
    }
  }

  /* 状态 */
  const S = {
    avatar: 'robot',
    photo: null,
    emotion: 'neutral',
    state: 'idle',
    singing: false,
    sing: 0,                       // 舞台/话筒淡入淡出 0..1
    mouthTarget: 0, mouth: 0,
    mouthWide: 0, mouthWideT: 0,   // 元音口型（+ 展唇 / − 圆唇）
    beatSec: null,                 // 外部传入的节拍时钟（与歌词同步）
    beatAcc: 0, beatAccT: 0,       // 当前音节重音（驱动灯柱亮度 / 高度）
    theme: { c1: '#5eead4', c2: '#818cf8' },
    preview: !!opts.preview,
    active: true,
    autoRotate: !!opts.autoRotate,
    t: 0, last: 0, raf: 0,
    blinkT: 2.4, blink: 0,
    swap: 0,
    cam: { d: 4.55, y: 1.10, ty: 1.02 },
    camTarget: Object.assign({}, CAM_PRESET.robot),
    height: 2.15,
  };
  const cur = Object.assign({}, BASE_POSE);
  const tgt = Object.assign({}, BASE_POSE);

  let rig = null;
  let rafId = 0;

  function rebuild() {
    if (rig) {
      holder.remove(rig.sway);
      rig.ctx.geos.forEach((g) => { try { g.dispose(); } catch (e) { /* ignore */ } });
      rig.ctx.mats.forEach((m) => { try { m.dispose(); } catch (e) { /* ignore */ } });
      rig.ctx.texs.forEach((t) => { try { t.dispose(); } catch (e) { /* ignore */ } });
      rig = null;
    }
    const builder = BUILDERS[S.avatar] || BUILDERS.robot;
    rig = builder(newCtx(), { theme: S.theme, photo: S.photo });
    holder.add(rig.sway);
    // 手持话筒：挂在持麦手（右）肘部的手心位置，并针对该角色求解持麦姿态
    rig.mic = null; rig.micPose = null;
    if (rig.armR && rig.armR.hand && rig.armR.elbow) {
      const hr = rig.armR.hand.scale ? Math.abs(rig.armR.hand.scale.x) : 0.09;
      // 团子胳膊短、身子圆，手只够到身体两侧：给它一支稍长的话筒才够得着嘴边
      const u = S.avatar === 'bun' ? 0.102 : (hr || 0.09) * 0.82;
      rig.mic = makeMic(rig.ctx, u, S.theme);
      rig.mic.group.position.copy(rig.armR.hand.position);
      rig.armR.elbow.add(rig.mic.group);
      rig.micPose = fitMicPose(rig, holder);
    }
    S.camTarget = Object.assign({}, CAM_PRESET[S.avatar] || CAM_PRESET.robot);
    S.height = rig.height || 2.1;
    S.swap = 1;
    // 光环尺寸随角色
    const rs = rig.ringScale || 0.95;
    ring.scale.setScalar(rs); ring2.scale.setScalar(rs); disc.scale.setScalar(rs);
      // 浮尘高度范围
    for (let i = 0; i < DUST_N; i++) dustPos[i * 3 + 1] = 0.1 + Math.random() * (S.height * 0.95);
    dustGeo.attributes.position.needsUpdate = true;
    aura.position.set(0, S.height * 0.52, -0.9);
    aura.scale.set(S.height * 1.45, S.height * 1.45, 1);
  }

  function applyTheme() {
    const c1 = new T.Color(S.theme.c1), c2 = new T.Color(S.theme.c2);
    rimL.color.copy(c1); rimR.color.copy(c2);
    ringMat.color.copy(c1); discMat.color.copy(c1);
    ring2Mat.color.copy(c2); auraMat.color.copy(c1); dustMat.color.copy(c1);
    // 舞台配色跟着舱内主题
    stDiscMat.color.copy(c1); stRingMat.color.copy(c1); stRing2Mat.color.copy(c2);
    sg.spots.forEach((sp, i) => sp.mat.color.copy(i ? c2 : c1));
    sg.bars.forEach((b) => b.mat.color.copy(b.odd ? c2 : c1));
    sg.feet.forEach((f) => f.mat.color.copy(c1));
    sg.sticks.forEach((s) => s.mat.color.copy((s.i + s.row) % 2 ? c2 : c1));
    sg.c1 = c1.clone(); sg.c2 = c2.clone();
    sg.hot = c1.clone().lerp(new T.Color(0xffffff), 0.62);
    if (rig && rig.ctx) {
      rig.ctx.themeMats.forEach((it) => {
        const col = it.role === 1 ? c1 : c2;
        if (it.mat.color) it.mat.color.copy(col);
        if (it.mat.emissive) it.mat.emissive.copy(col);
      });
    }
  }

  /* 每帧目标姿态 */
  function computeTarget(t) {
    const p = tgt;
    for (const k in BASE_POSE) p[k] = BASE_POSE[k];
    const st = S.state, emo = S.emotion, singing = S.singing;
    const br = Math.sin(t * 1.7), br2 = Math.sin(t * 1.6 + 0.6);

    p.bY = -0.012 + br * 0.012;
    p.bZ = Math.sin(t * 0.62) * 0.012;
    p.bRY = Math.sin(t * 0.45) * 0.05;
    p.tSY = 1 + br * 0.014;
    p.hRX = 0.015 + br2 * 0.012;
    p.hRY = Math.sin(t * 0.38) * 0.07;
    p.hRZ = Math.sin(t * 0.52) * 0.025;

    if (emo === 'happy') {
      p.bY += Math.abs(Math.sin(t * 3.0)) * 0.018;
      p.aLsz = -0.36; p.aRsz = 0.36;
      p.hRZ += Math.sin(t * 3.0) * 0.05;
      p.tRX = -0.02;
    } else if (emo === 'sad') {
      p.tRX = 0.07; p.hRX = 0.22; p.hRZ = -0.05; p.bY -= 0.02;
      p.aLsz = -0.06; p.aRsz = 0.06; p.aLex = -0.08; p.aRex = -0.08;
    } else if (emo === 'surprised') {
      p.hRX = -0.06; p.bY += 0.02; p.aLsz = -0.78; p.aRsz = 0.78; p.aLex = -0.95; p.aRex = -0.95;
    } else if (emo === 'thinking') {
      p.hRZ += 0.10; p.hRX += 0.05;
    } else if (emo === 'sleepy') {
      p.hRX += 0.13; p.tRX += 0.04; p.bY -= 0.02;
    }

    if (singing) {
      /* 放歌舞台：右手持麦贴在嘴边，左手空手做舞台手势，身体随拍律动 */
      const bt = (S.beatSec != null) ? S.beatSec : t;
      const ph = (bt / BEAT_SEC) * Math.PI * 2;
      const s = Math.sin(ph), c = Math.cos(ph);
      const pulse = Math.pow(Math.max(0, s), 2);          // 落拍
      const lift = 0.5 + 0.5 * Math.sin(ph * 0.25 - 0.6); // 一小节（4 拍 = 一句歌词）一循环的乐句手势
      /* 一句歌词 3.4s：句尾 0.45s 轻点头收句，句首 0.34s 换气抬胸 */
      const lineT = ((bt % 3.4) + 3.4) % 3.4;
      const bow = lineT > 2.95 ? Math.sin(((lineT - 2.95) / 0.45) * Math.PI) : 0;
      const breath = lineT < 0.34 ? Math.sin((lineT / 0.34) * Math.PI) : 0;
      const mp = (rig && rig.micPose) || { sx: -0.85, sy: 0, sz: -0.15, ex: -2.0, ez: 0 };
      // 持麦手：解出来的姿态 + 随拍轻推轻放（话筒不离开嘴边）
      p.aRsx = mp.sx + 0.030 * s - 0.02 * pulse;
      p.aRsy = mp.sy + 0.025 * s;
      p.aRsz = mp.sz + 0.030 * c;
      p.aRex = mp.ex - 0.045 * s - 0.035 * pulse;
      p.aRRz = mp.ez + 0.030 * s;
      // 身体摇摆：左右换重心 + 落拍屈膝下沉
      p.bX = 0.072 * s;
      p.bZ = 0.050 * Math.sin(ph + 0.35);
      p.bY = -0.03 + 0.042 * pulse + 0.014 * Math.sin(ph * 2 + 0.4);
      p.bRY = 0.15 * s;
      p.bRZ = -0.05 * s;
      p.bRX = 0.025 + 0.015 * c;
      p.tRY = -0.11 * s; p.tRZ = -0.045 * s; p.tRX = 0.01 - 0.02 * pulse;
      p.tSY = 1 + 0.02 * pulse;
      // 头：点头打拍子，略偏向话筒
      p.hRX = 0.055 + 0.045 * Math.max(0, s) + 0.014 * Math.sin(ph * 2);
      p.hRZ = 0.09 * s - 0.03;
      p.hRY = -0.05 * s - 0.04;
      // 左手空手：由低到高展开，像在舞台上向观众递歌
      p.aLsx = -0.30 - 0.30 * lift + 0.10 * s;
      p.aLsy = 0.18 + 0.18 * lift;
      p.aLsz = -(0.52 + 0.95 * lift + 0.14 * s);
      p.aLex = -(0.92 + 0.55 * lift + 0.20 * Math.sin(ph + 0.8));
      p.aLRz = -0.25 - 0.22 * lift;
      // 脚下：左右交替屈膝
      p.lLk = 0.10 + 0.16 * Math.max(0, s); p.lRk = 0.10 + 0.16 * Math.max(0, -s);
      p.lLhx = -0.04 - 0.05 * Math.max(0, s); p.lRhx = -0.04 - 0.05 * Math.max(0, -s);
      p.tail = 0.5 * s; p.ear = 0.10 * s; p.leaf = 0.26 * s; p.orb = 0.5 + 0.5 * pulse;
      /* 句尾点头收句 + 句首换气 */
      p.hRX += 0.17 * bow;
      p.tRX += 0.055 * bow;
      p.bRX += 0.03 * bow;
      p.bY -= 0.03 * bow;
      p.aLsx += 0.10 * bow;
      p.tSY += 0.024 * breath;
      p.bY += 0.014 * breath;
      p.hRX -= 0.035 * breath;

      /* —— 角色专属舞台风格（v1.9） —— */
      const who = S.avatar;
      if (who === 'cat') {
        /* 喵酱：尾巴大幅甩动、耳朵跟拍抖、腰摆更大 */
        p.tail = 0.88 * s + 0.12;
        p.ear = 0.16 * Math.sin(ph * 2);
        p.bRZ *= 1.28;
        p.bX *= 1.1;
      } else if (who === 'astro') {
        /* 星仔：低重力漂浮——身体上浮、双腿慢悠悠蹬、空手向上飘 */
        const fl = Math.sin(ph * 0.5);
        p.bY = 0.05 + 0.035 * pulse + 0.028 * fl + 0.012 * breath;
        p.bRX = -0.055 + 0.03 * fl;
        p.lLhx = -0.24 - 0.10 * fl; p.lRhx = -0.24 + 0.10 * fl;
        p.lLk = 0.34 + 0.20 * fl; p.lRk = 0.34 - 0.20 * fl;
        p.aLsx = -0.46 - 0.22 * lift;
        p.aLsy = 0.16;
        p.aLsz = -(0.78 + 0.52 * lift + 0.12 * s);
        p.aLex = -(1.12 + 0.32 * Math.sin(ph + 0.8));
        p.aLRz = -0.2 - 0.15 * lift;
        p.orb = 0.55 + 0.45 * pulse;
      } else if (who === 'bun') {
        /* 团团：落拍小跳（挤压—回弹）+ 叶子甩动 */
        const hop = Math.pow(Math.max(0, s), 1.5);
        p.bY = -0.07 + 0.16 * hop + 0.014 * breath;
        p.tSY = 1 - 0.07 * pulse + 0.055 * hop + 0.02 * breath;
        p.bZ = 0.06 * Math.sin(ph);
        p.leaf = 0.55 * s;
        p.lLk = 0.06 + 0.10 * hop; p.lRk = 0.06 + 0.10 * hop;
        p.lLhx = -0.03 - 0.03 * hop; p.lRhx = -0.03 - 0.03 * hop;
        p.aLsz = -(0.45 + 1.0 * lift + 0.16 * s);
        p.hRX += 0.05 * hop;
      } else if (who === 'robot') {
        /* 机甲小智：落拍耸肩 + 机械式头部左右摆（两拍一换） */
        p.tSY += 0.022 * pulse + 0.018 * breath;
        p.aLsx -= 0.10 * pulse;
        p.aLsz *= 1.06;
        p.hRZ += 0.05 * Math.sin(ph * 0.5);
      }
      return;
    }

    if (st === 'listening') {
      const w = Math.sin(t * 1.8);
      p.bRX = 0.05 + w * 0.012;
      p.hRX = -0.05; p.hRZ = -0.15 + w * 0.03; p.hRY = 0.12; p.tRY = 0.06;
      // 右手抬到耳边（手肘外展、小臂折向头侧）
      p.aRsy = -0.35; p.aRsx = 0.15; p.aRsz = 2.28 + w * 0.04; p.aRex = -2.26 + w * 0.06; p.aRRz = 0.35;
      // 左手自然下垂略靠后
      p.aLsx = 0.25; p.aLsz = -0.22; p.aLex = -0.3;
      p.lLk = 0.05; p.lRk = 0.05; p.bY -= 0.02;
      p.tail = 0.16 * Math.sin(t * 3.0); p.ear = 0.12 + 0.05 * w; p.orb = 0.55 + 0.25 * Math.sin(t * 4.2);
    } else if (st === 'thinking') {
      const w = Math.sin(t * 1.9);
      p.hRX = 0.10 + w * 0.02; p.hRZ = 0.12; p.hRY = -0.10; p.tRY = -0.05;
      // 右手托腮
      p.aRsy = -0.28; p.aRsx = -1.0 + w * 0.04; p.aRsz = -0.32; p.aRex = -1.95 + w * 0.05; p.aRRz = 0.5;
      // 左手环在腰前
      p.aLsx = -0.32; p.aLsz = 0.32; p.aLex = -1.15;
      p.bY -= 0.015;
      p.tail = 0.1 * Math.sin(t * 1.4); p.ear = 0.04 * w; p.orb = 0.45 + 0.25 * Math.sin(t * 2.2);
    } else if (st === 'speaking') {
      const g = t * Math.PI * 2 * 1.08;
      const amp = S.mouth;
      p.bY += Math.sin(t * Math.PI * 2 * 2.16) * 0.012 * (0.5 + amp);
      p.tRY = Math.sin(g * 0.5) * 0.05;
      p.tRX = 0.02 + Math.sin(g) * 0.015;
      p.hRX = 0.02 + Math.sin(g) * 0.05 + amp * 0.03;
      p.hRZ = Math.sin(g * 0.5 + 0.6) * 0.055;
      p.hRY = Math.sin(g * 0.5) * 0.06;
      // 双手交替比划
      p.aRsx = -0.55 - 0.42 * Math.sin(g);
      p.aRsz = 0.5 + 0.16 * Math.sin(g * 0.5 + 1.0);
      p.aRex = -1.12 - 0.35 * Math.sin(g + 0.6);
      p.aRRz = 0.25;
      p.aLsx = -0.32 - 0.26 * Math.sin(g + Math.PI);
      p.aLsz = -0.46 - 0.12 * Math.sin(g * 0.5);
      p.aLex = -0.95 - 0.26 * Math.sin(g + Math.PI + 0.4);
      p.aLRz = -0.2;
      p.tail = 0.22 * Math.sin(t * 4.2); p.ear = 0.07 * Math.sin(t * 5.0); p.orb = 0.35 + 0.5 * amp;
    } else if (st === 'sleeping') {
      const b3 = Math.sin(t * 1.05);
      p.bY = -0.085 + b3 * 0.010;
      p.bRX = 0.09; p.tRX = 0.10;
      p.hRX = 0.42 + b3 * 0.02; p.hRZ = 0.10; p.hRY = 0.06;
      p.aLsx = -0.15; p.aLsz = -0.08; p.aLex = -0.52;
      p.aRsx = -0.15; p.aRsz = 0.08; p.aRex = -0.52;
      p.lLk = 0.08; p.lRk = 0.08; p.lLhz = -0.07; p.lRhz = 0.07;
      p.tSY = 1 + b3 * 0.02;
      p.tail = 0.05 * b3; p.leaf = 0.05 * b3; p.orb = 0.15;
    } else {
      // idle 附属件
      p.tail = (emo === 'happy' ? 0.35 : 0.18) * Math.sin(t * 2.0) + 0.08 * Math.sin(t * 1.3);
      p.ear = 0.035 * Math.sin(t * 3.1);
      p.leaf = 0.10 * Math.sin(t * 2.2) + (emo === 'happy' ? 0.06 * Math.sin(t * 4.2) : 0);
      p.orb = 0.45 + 0.3 * Math.sin(t * 2.6);
    }
  }

  function applyPose() {
    if (!rig) return;
    const p = cur;
    rig.sway.position.set(p.bX, p.bY, p.bZ);
    rig.sway.rotation.set(p.bRX, p.bRY, p.bRZ);
    rig.sway.scale.setScalar(1 + 0.05 * S.swap);
    rig.torso.rotation.set(p.tRX, p.tRY, p.tRZ);
    rig.torso.scale.set(1, p.tSY, 1);
    rig.headPivot.rotation.set(p.hRX, p.hRY, p.hRZ);
    rig.armL.shoulder.rotation.set(p.aLsx, p.aLsy, p.aLsz);
    rig.armL.elbow.rotation.set(p.aLex, 0, p.aLRz);
    rig.armR.shoulder.rotation.set(p.aRsx, p.aRsy, p.aRsz);
    rig.armR.elbow.rotation.set(p.aRex, 0, p.aRRz);
    rig.legL.hip.rotation.set(p.lLhx, 0, p.lLhz);
    rig.legL.knee.rotation.x = p.lLk;
    rig.legR.hip.rotation.set(p.lRhx, 0, p.lRhz);
    rig.legR.knee.rotation.x = p.lRk;

    // 附属件
    const A = rig.anim || {};
    if (A.tail) { A.tail.rotation.y = p.tail; A.tail.rotation.x = 0.06 * Math.sin(S.t * 1.6); }
    if (A.tailL) { A.tailL.rotation.z = 0.42 - 0.16 * p.tail; A.tailL.rotation.x = 0.07 * p.tail; }
    if (A.tailR) { A.tailR.rotation.z = -0.42 - 0.16 * p.tail; A.tailR.rotation.x = 0.07 * p.tail; }
    if (A.earL) { A.earL.rotation.z = 0.28 + p.ear; }
    if (A.earR) { A.earR.rotation.z = -0.28 - p.ear; }
    if (A.leaf) { A.leaf.rotation.z = p.leaf * 0.9; A.leaf.rotation.x = 0.04 * Math.sin(S.t * 1.7); }
    if (A.skirt) { A.skirt.rotation.z = p.bZ * 0.55; A.skirt.rotation.x = 0.03 * Math.abs(p.bZ); }
    if (A.halo) { A.halo.rotation.z = S.t * 0.8; }
    if (A.orb) {
      A.orb.forEach((it) => {
        const sc = it.base * (1 + it.amp * (p.orb - 0.35));
        if (it.axis === 's') it.obj.scale.setScalar(sc);
      });
    }
    if (A.core) {
      const k = 1 + 0.10 * Math.sin(S.t * 3.4) + 0.08 * p.orb;
      A.core.scale.set(0.066 * k, 0.066 * k, 0.035);
    }
    // 脸部：眼睛开合 / 嘴型
    const f = rig.face;
    if (f) {
      let open = 1;
      if (S.state === 'sleeping') open = 0.02;
      else if (S.blink > 0.5) open = 0.08;
      else if (S.emotion === 'happy') open = 0.62;
      else if (S.emotion === 'surprised') open = 1.22;
      else if (S.emotion === 'sleepy') open = 0.36;
      if (f.eyeL && f.eyeBase) {
        f.eyeL.scale.set(f.eyeBase.x * (S.emotion === 'surprised' ? 1.12 : 1), Math.max(0.05, f.eyeBase.y * open), f.eyeBase.z);
        f.eyeR.scale.set(f.eyeBase.x * (S.emotion === 'surprised' ? 1.12 : 1), Math.max(0.05, f.eyeBase.y * open), f.eyeBase.z);
      }
      if (f.mouth && f.mouthBase) {
        const amp = S.mouth;
        let mx = f.mouthBase.x * (1 + 0.10 * amp);
        let my = f.mouthBase.y * (1 + amp * f.mouthOpen) * f.baseSmile;
        // 元音口型（v1.9 起说话也带）：展唇拉宽 / 圆唇收窄并拉高；唱歌时更夸张
        const vowel = S.sing > 0.02 ? S.sing : (S.state === 'speaking' ? 0.8 : 0);
        if (vowel > 0.02 && amp > 0.02) {
          const w = S.mouthWide * amp;
          mx = f.mouthBase.x * (1 + 0.10 * amp) * (1 + 0.42 * w * vowel) * (1 - 0.08 * vowel * amp);
          my = f.mouthBase.y * (1 + amp * f.mouthOpen * (1 + 0.18 * vowel)) * f.baseSmile * (1 + 0.28 * Math.max(0, -S.mouthWide) * amp * vowel);
        }
        if (S.emotion === 'surprised' && amp < 0.12) { mx *= 1.35; my = f.mouthBase.y * 2.1; }
        if (S.emotion === 'happy' && amp < 0.1) { my *= 1.3; }
        if (S.emotion === 'sad' && amp < 0.1) { mx *= 0.85; }
        f.mouth.scale.set(mx, my, f.mouthBase.z);
      }
    }
  }

  function resizeIfNeeded() {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (w < 4 || h < 4) return false;
    const dpr = Math.min(S.preview ? 1.6 : 2, window.devicePixelRatio || 1);
    const pw = Math.round(w * dpr), ph = Math.round(h * dpr);
    if (canvas.width !== pw || canvas.height !== ph) {
      renderer.setPixelRatio(dpr);
      renderer.setSize(w, h, false);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    }
    return true;
  }

  function frame(now) {
    rafId = requestAnimationFrame(frame);
    if (!S.active) { S.last = now; return; }
    if (!resizeIfNeeded()) { S.last = now; return; }
    const dt = Math.min(0.05, S.last ? (now - S.last) / 1000 : 0.016);
    S.last = now;
    S.t += dt;

    // 嘴型平滑（唱歌时咬字快，收放更利落）
    S.mouth = damp(S.mouth, S.mouthTarget, S.singing ? 34 : 18, dt);
    // 唱歌：舞台/话筒显现程度 + 元音口型平滑（节拍时钟由外部传入，和歌词对齐）
    S.sing = damp(S.sing, S.singing ? 1 : 0, 7.5, dt);
    S.mouthWide = damp(S.mouthWide, (S.singing || S.state === 'speaking') ? S.mouthWideT : 0, 15, dt);
    S.beatAcc = damp(S.beatAcc, S.singing ? S.beatAccT : 0, 16, dt);
    const beatT = S.singing ? (S.beatSec != null ? S.beatSec : S.t) : S.t;
    const beatPh = (beatT / BEAT_SEC) * Math.PI * 2;
    const beatPulseNow = 0.5 + 0.5 * Math.abs(Math.sin(beatPh));
    // 眨眼
    S.blinkT -= dt;
    if (S.blinkT <= 0) {
      if (S.blinkT > -0.13) { S.blink = 1; }
      else { S.blinkT = 2.4 + Math.random() * 2.9; S.blink = 0; }
    } else if (S.blinkT > 0.2) { S.blink = 0; }
    S.swap = damp(S.swap, 0, 6, dt);

    computeTarget(S.t);
    for (const k in tgt) {
      cur[k] = damp(cur[k], tgt[k], k === 'orb' || k === 'tSY' ? 13 : 9.5, dt);
    }
    applyPose();

    // 镜头平滑跟随角色（放歌时略微推近，像站上舞台）
    S.cam.d = damp(S.cam.d, S.camTarget.dist * (1 - 0.10 * S.sing), 3.2, dt);
    S.cam.y = damp(S.cam.y, S.camTarget.y + 0.10 * S.sing, 3.2, dt);
    S.cam.ty = damp(S.cam.ty, S.camTarget.ty + 0.02 * S.sing, 3.2, dt);
    camera.position.set(0, S.cam.y, S.cam.d);
    camera.lookAt(0, S.cam.ty, 0);

    // 角色整体：预览时轻微自转展示全身
    if (S.preview) {
      holder.rotation.y = Math.sin(S.t * 0.62) * 0.42;
    } else {
      holder.rotation.y = damp(holder.rotation.y, 0, 6, dt);
    }

    // 光环呼吸 / 节拍
    const beatPulse = S.singing ? beatPulseNow : 0.5 + 0.5 * Math.sin(S.t * 1.8);
    ring.position.y = 0.006 + 0.004 * beatPulse;
    ringMat.opacity = 0.42 + 0.28 * beatPulse;
    ring2.rotation.z = S.t * 0.25;
    auraMat.opacity = 0.22 + 0.10 * beatPulse;
    dust.rotation.y = S.t * 0.08;

    // 手持话筒：只在放歌模式出现（淡出后彻底隐藏）
    if (rig && rig.mic) {
      const vis = S.sing > 0.02;
      rig.mic.group.visible = vis;
      if (vis) {
        rig.mic.group.scale.setScalar(0.55 + 0.45 * S.sing);
        const gm = rig.mic.mats && rig.mic.mats.glow;
        if (gm) gm.emissiveIntensity = 1.15 + 1.0 * beatPulse;
      }
    }
    // 放歌舞台：台面光环 + 两束聚光 + 背后灯柱 + 脚灯，全部跟拍
    stageG.visible = S.sing > 0.02;
    if (stageG.visible) {
      const k = S.sing;
      const beat = 0.5 + 0.5 * Math.max(0, Math.sin(beatPh));
      const breathe = 0.85 + 0.15 * Math.sin(S.t * 1.3);
      stDiscMat.opacity = 0.085 * k * (0.7 + 0.5 * beat);
      stRingMat.opacity = 0.60 * k * (0.62 + 0.38 * beat);
      stRing.scale.setScalar(1 + 0.015 * beat * k);
      stRing2Mat.opacity = 0.28 * k * (0.6 + 0.4 * beat);
      stRing2.rotation.z = S.t * 0.2;
      sg.spots[0].mat.opacity = 0.080 * k * breathe * (0.72 + 0.28 * beat);
      sg.spots[1].mat.opacity = 0.080 * k * breathe * (0.72 + 0.28 * Math.sin(beatPh + 1.4));
      const acc = S.beatAcc;                       // 当前音节重音：灯柱更高更亮、颜色偏亮白
      sg.bars.forEach((b) => {
        const w = 0.5 + 0.5 * Math.sin(beatPh * 0.5 + b.i * 0.72 + S.t * 0.6);
        const hh = b.h * (0.30 + 0.70 * w) * (0.62 + 0.38 * Math.abs(Math.sin(beatPh * 0.25 + b.i * 0.9)))
          * (1 + 0.55 * acc * (0.55 + 0.45 * Math.sin(b.i * 1.9 + 0.6)));
        b.mesh.scale.y = Math.max(0.02, hh * k);
        b.mat.opacity = (0.30 + 0.34 * w + 0.24 * acc) * k;
        b.mat.color.copy(b.odd ? sg.c2 : sg.c1);
        if (acc > 0.01 && sg.hot) b.mat.color.lerp(sg.hot, Math.min(0.75, 0.62 * acc));
      });
      sg.feet.forEach((f) => {
        const w = 0.5 + 0.5 * Math.sin(beatPh - f.i * 0.85);
        f.mesh.scale.setScalar(0.8 + 0.8 * w * (0.6 + 0.4 * beat));
        f.mat.opacity = (0.32 + 0.58 * w) * k;
      });
      /* 台下观众荧光棒：左右挥舞 + 随拍点动 */
      sg.sticks.forEach((s) => {
        const sw = 0.5 * Math.sin(S.t * 2.3 + s.ph * 1.7) + 0.16 * Math.sin(beatPh + s.ph);
        s.mesh.rotation.z = s.rot + sw * (0.45 + 0.35 * beat);
        s.mesh.position.y = s.by + 0.03 * Math.abs(Math.sin(beatPh * 0.5 + s.ph));
        s.mat.opacity = (0.42 + 0.42 * (0.5 + 0.5 * Math.sin(beatPh + s.ph * 0.9))) * k;
      });
    }

    // 浮尘上升
    let dirty = false;
    for (let i = 0; i < DUST_N; i++) {
      const sp = dustSeed[i * 2];
      dustPos[i * 3 + 1] += (0.05 + sp * 0.08) * dt * (S.singing ? 2.2 : 1);
      dustPos[i * 3] += Math.sin(S.t * 0.8 + dustSeed[i * 2 + 1]) * 0.03 * dt;
      if (dustPos[i * 3 + 1] > S.height * 1.08) {
        dustPos[i * 3 + 1] = 0.08;
      }
      dirty = true;
    }
    if (dirty) dustGeo.attributes.position.needsUpdate = true;

    // 发光材质微闪
    if (rig && rig.ctx) {
      rig.ctx.glowMats.forEach((m, i) => {
        const base = m.userData.baseEmissive || 1;
        m.emissiveIntensity = base * (0.92 + 0.10 * Math.sin(S.t * 3.1 + i * 1.7));
      });
    }

    renderer.render(scene, camera);
  }

  /* 初始化 */
  rebuild();
  applyTheme();
  rafId = requestAnimationFrame(frame);

  return {
    ok: true,
    canvas: canvas,
    _internals: { scene: scene, camera: camera, renderer: renderer, holder: holder, fx: fx, getRig: function () { return rig; } },
    setAvatar: function (id) {
      if (!BUILDERS[id] || S.avatar === id) return;
      S.avatar = id;
      rebuild();
    },
    setPhoto: function (payload) {
      S.photo = payload || null;
      if (S.avatar === 'photo') rebuild();
    },
    setEmotion: function (e) { S.emotion = e || 'neutral'; },
    setState: function (s) { S.state = s || 'idle'; },
    setSinging: function (on) { S.singing = !!on; },
    setMouth: function (amp, wide) {
      S.mouthTarget = clamp(Number(amp) || 0, 0, 1);
      if (wide != null && isFinite(Number(wide))) S.mouthWideT = clamp(Number(wide), -1, 1);
    },
    setBeat: function (sec, accent) {
      S.beatSec = isFinite(Number(sec)) ? Number(sec) : null;
      if (accent != null && isFinite(Number(accent))) S.beatAccT = clamp(Number(accent), 0, 1);
    },
    setTheme: function (c1, c2) {
      if (c1) S.theme.c1 = c1;
      if (c2) S.theme.c2 = c2;
      applyTheme();
    },
    setActive: function (on) { S.active = !!on; S.last = 0; },
    resize: function () { resizeIfNeeded(); },
    dispose: function () {
      cancelAnimationFrame(rafId);
      S.active = false;
      if (rig) {
        holder.remove(rig.sway);
        rig.ctx.geos.forEach((g) => g.dispose());
        rig.ctx.mats.forEach((m) => m.dispose());
        rig.ctx.texs.forEach((t) => t.dispose());
        rig = null;
      }
      [ringMat, ring2Mat, discMat, auraMat, dustMat, stDiscMat, stRingMat, stRing2Mat].forEach((m) => m.dispose());
      sg.spots.forEach((sp) => { sp.mat.dispose(); sp.geo.dispose(); });
      sg.bars.forEach((b) => { b.mat.dispose(); b.mesh.geometry.dispose(); });
      sg.feet.forEach((f) => { f.mat.dispose(); f.mesh.geometry.dispose(); });
      sg.sticks.forEach((s) => { s.mat.dispose(); });
      try { stickGeo.dispose(); } catch (e) { /* ignore */ }
      [ring.geometry, ring2.geometry, disc.geometry, dustGeo].forEach((g) => g.dispose());
      auraTex.dispose();
      renderer.dispose();
    },
    getDebug: function () {
      return {
        avatar: S.avatar, state: S.state, emotion: S.emotion, singing: S.singing,
        mouth: S.mouth, mouthWide: S.mouthWide, height: S.height, hasRig: !!rig,
        sing: S.sing, stage: stageG.visible,
        micVisible: !!(rig && rig.mic && rig.mic.group.visible),
        micPose: rig && rig.micPose ? {
          err: +rig.micPose.err.toFixed(4),
          sx: +rig.micPose.sx.toFixed(3), sy: +rig.micPose.sy.toFixed(3), sz: +rig.micPose.sz.toFixed(3),
          ex: +rig.micPose.ex.toFixed(3), ez: +rig.micPose.ez.toFixed(3),
        } : null,
        beatSec: S.beatSec,
        beatAcc: +S.beatAcc.toFixed(3),
        sticks: sg.sticks.length,
        pose: { bY: cur.bY, hRX: cur.hRX, hRZ: cur.hRZ, aRsz: cur.aRsz, aRex: cur.aRex, aLsz: cur.aLsz, aLex: cur.aLex, lLk: cur.lLk, lRk: cur.lRk },
        info: renderer.info && renderer.info.render ? { triangles: renderer.info.render.triangles, calls: renderer.info.render.calls } : null,
        size: [canvas.width, canvas.height],
      };
    },
  };
}

global.HoloAvatar3D = {
  supported: true,
  create: create,
  CAM_PRESET: CAM_PRESET,
};

})(window);
