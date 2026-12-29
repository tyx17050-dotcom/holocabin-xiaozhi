/* ============================================================
   全息舱 × 小智 · 交互原型
   本地演示模式：内置一个规则大脑，模拟「ASR → LLM → MCP 工具 → TTS」全链路
   桥接模式：通过 WebSocket 接收桥接服务( bridge/server.py )下发的事件
   v1.6：回复播报带「语气」——情绪韵律(rate/pitch/volume) + 文本口吻层 + 分句气口
   v1.7：放歌舞台——持麦演唱姿态(3D 引擎按角色求解持麦角)、舞台灯效只在放歌时出现、
         口型由歌词音节包络驱动(逐字开合 + 元音口型宽/圆)
   v1.8：播报去 AI 味——回复默认整句一次合成(与试听样音同一条合成路，不再多段拼接)、
         试听与播报共用同一条 WebAudio 人声处理链(EQ + 轻压缩 + 轻混响)、
         修正「探测未完成就掉进系统语音」的竞态、引擎未启动时明确提示原因与启动方式
   v1.9：① 放歌时带真实伴奏——WebAudio 离线实时合成(3 首各一套：梦幻八音盒 / 合成波 / 暖钢琴 lo-fi)，
            一拍 0.85s、一句歌词正好一小节 3.4s，跟口型 / 舞台同一时钟；暂停/停止立即静音
         ② 音量：人声 / 伴奏两条滑杆 + 记忆(场景、亮度、播报开关、音量、接入方式都存本机)
         ③ 说话也带元音口型：播报时用频谱重心估「展唇 / 圆唇」，和唱歌共用 setMouth(amp, wide)
         ④ 舞台加料：台下观众荧光棒、句尾点头换气、灯柱跟音节重音、彩带、角色专属舞台动作
         ⑤ 新指令：大声点/小声点、伴奏大小、上一首、再来一遍、我喜欢…/老样子、记一下/提醒我到点播报
         ⑥ PWA：manifest + Service Worker，可添加到主屏幕离线打开（GitHub Pages 可直接访问）
   v2.0：① 内置曲库——21 首 CC 授权流行曲目（人声流行 / 合成器流行 / 轻快器乐 / 放松器乐），
            歌单面板搜索 / 分类 / 点选即播；tracks/tracks.json 可继续加歌，离线用内嵌副本
         ② 本机选歌——歌单里「从本机选歌」或把 mp3 / m4a / wav / ogg / flac 拖进页面，
            只在本机用 blob 地址播放、不上传；可随时从歌单移除
         ③ 播放器双音源——真实歌曲走 <audio>（进度 / 暂停 / 结束自动下一首 / 加载失败跳过），
            原创曲目沿用 WebAudio 实时合成；舞台 / 持麦 / 口型 / 音乐滑杆两者通用
         ④ 新口令：「来首流行歌」「放一首 Dirtbag」「打开歌单」；「我喜欢《…》」支持曲库任意曲目并按 id 记忆
   v2.1：① 本机曲库自动扫描——本地引擎扫描音乐软件的下载目录 / 音乐文件夹（支持自定义目录），
            歌单里「本机曲库」分类直接点播，不再手动选文件（加密格式 ncm/qmc/mgg 只计数提示）
         ② 系统伴唱——在网易云 / QQ 音乐等任意软件里放歌，浏览器采集系统声音（getDisplayMedia），
            全息舱跟外部音乐的节拍、响度、频谱实时律动：口型 / 舞台灯柱 / 荧光棒 / 摇摆
   ============================================================ */
(() => {
'use strict';

const $ = (s) => document.querySelector(s);
const $$ = (s) => Array.from(document.querySelectorAll(s));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

/* ---------------- 常量 ---------------- */
const SCENES = {
  moon:   { name: '月夜', color: '#7dd3fc', color2: '#3b82f6' },
  aurora: { name: '极光', color: '#5eead4', color2: '#818cf8' },
  sakura: { name: '樱云', color: '#fda4d4', color2: '#f472b6' },
  cyber:  { name: '赛博', color: '#f0abfc', color2: '#8b5cf6' },
  sunset: { name: '余晖', color: '#fcd34d', color2: '#fb7185' },
};
const STATE_CN = { idle: '待机', listening: '聆听中', thinking: '思考中', speaking: '说话中', sleeping: '休眠' };
const EMOTION_CN = { neutral: '平静', happy: '开心', sad: '难过', surprised: '惊讶', thinking: '思考', sleepy: '困倦' };

/* 全息形象表情：SVG path（viewBox 200×220） */
const FACE = {
  neutral:   { eyeL: 'M70 104 Q79 92 88 104 Q79 116 70 104 Z', eyeR: 'M112 104 Q121 92 130 104 Q121 116 112 104 Z', mouth: 'M86 140 Q100 150 114 140' },
  happy:     { eyeL: 'M69 108 Q79 92 89 108', eyeR: 'M111 108 Q121 92 131 108', mouth: 'M80 134 Q100 160 120 134' },
  sad:       { eyeL: 'M70 108 Q79 98 88 108 Q79 118 70 108 Z', eyeR: 'M112 108 Q121 98 130 108 Q121 118 112 108 Z', mouth: 'M86 150 Q100 138 114 150' },
  surprised: { eyeL: 'M79 96 m-12 0 a12 14 0 1 0 24 0 a12 14 0 1 0 -24 0', eyeR: 'M121 96 m-12 0 a12 14 0 1 0 24 0 a12 14 0 1 0 -24 0', mouth: 'M100 142 m-8 0 a8 10 0 1 0 16 0 a8 10 0 1 0 -16 0' },
  thinking:  { eyeL: 'M79 106 m-5 0 a5 5 0 1 0 10 0 a5 5 0 1 0 -10 0', eyeR: 'M112 102 Q121 92 130 102 Q121 114 112 102 Z', mouth: 'M88 144 Q100 138 112 144' },
  sleepy:    { eyeL: 'M70 106 Q79 116 88 106', eyeR: 'M112 106 Q121 116 130 106', mouth: 'M92 144 Q100 150 108 144' },
};

/* 3D 角色（rig）表情：SVG 坐标 200×200，弯弯笑眼更亲和 */
const RIG_FACE = {
  neutral:   { eyeL: 'M62 92 Q74 80 86 92', eyeR: 'M114 92 Q126 80 138 92', mouth: 'M84 126 Q100 138 116 126' },
  happy:     { eyeL: 'M62 95 Q74 78 86 95', eyeR: 'M114 95 Q126 78 138 95', mouth: 'M78 120 Q100 150 122 120' },
  sad:       { eyeL: 'M64 90 Q75 100 86 90', eyeR: 'M114 90 Q125 100 136 90', mouth: 'M86 136 Q100 124 114 136' },
  surprised: { eyeL: 'M64 86 m-9 0 a9 11 0 1 0 18 0 a9 11 0 1 0 -18 0', eyeR: 'M116 86 m-9 0 a9 11 0 1 0 18 0 a9 11 0 1 0 -18 0', mouth: 'M100 130 m-6 0 a6 8 0 1 0 12 0 a6 8 0 1 0 -12 0' },
  thinking:  { eyeL: 'M64 92 Q75 82 86 92', eyeR: 'M114 90 Q126 80 138 90 Q127 100 116 92', mouth: 'M90 130 Q100 124 110 130' },
  sleepy:    { eyeL: 'M64 94 Q75 102 86 94', eyeR: 'M114 94 Q126 102 136 94', mouth: 'M93 130 Q100 134 107 130' },
};

/* ---------------- 语音包（真实神经网络发音） ----------------
   每个「语音包」= Edge TTS（微软神经网络语音，免密钥）里的一个真实发音人 + 韵律参数。
   - 试听：播放预生成样音 prototype/voices/<id>.mp3（离线也能听）
   - 对话回复：由 bridge/server.py 的 /tts 实时合成；引擎不在线时回退到系统语音（会明确标注）
   - 引擎表与 bridge/voicepacks.py、prototype/voices/manifest.json 保持一致
  - v1.5：分「普通话 / 方言」两组：普通话 7 款 + 方言 8 款（东北 / 陕西 / 川渝 / 粤语 / 台湾腔）
  - v1.5：回复文本随语音包本地化（localizeReply），播报声线与回复说法一起同步
  - v1.6：/tts 带 emotion 参数按情绪调 rate/pitch/volume；flavorReply 补语气词与句尾口气；splitSpeech 分句留气口
  - v1.8：splitSpeech 改为「整句优先」（≤48 字整句一次合成，长文本才切 2 段）；试听/播报共用一条人声处理链 */
const VOICES = {
  /* —— 普通话（7 款） —— */
  xiaozhi: {
    id: 'xiaozhi', group: 'mandarin', name: '小智 · 元气少年', short: '小智', emoji: '🤖', desc: '默认 · 清爽有朝气',
    engine: 'zh-CN-YunxiNeural', rate: '+6%', pitch: '+2Hz', file: 'xiaozhi.mp3',
    sample: '你好呀，我是小智！今天的全息舱，想听点什么？我住在这里，随时等你开口。',
    /* 以下仅用于「系统语音兜底」 */
    fpRate: 1.06, fpPitch: 1.04, lang: 'zh-CN', prefer: [/Yunxi|Xiaoyi|Yunyang|Kangkang/i],
  },
  nuan: {
    id: 'nuan', group: 'mandarin', name: '小暖 · 温柔姐姐', short: '小暖', emoji: '🌸', desc: '温柔知性 · 语速偏慢',
    engine: 'zh-CN-XiaoxiaoNeural', rate: '-4%', pitch: '-2Hz', file: 'nuan.mp3',
    sample: '晚上好呀，累了一天吧。把灯调暗一点，我陪你听首歌，慢慢说说话。',
    fpRate: 0.94, fpPitch: 1.0, lang: 'zh-CN', prefer: [/Xiaoxiao|Yaoyao|Huihui|Tingting|Female|女/i],
  },
  che: {
    id: 'che', group: 'mandarin', name: '小澈 · 磁性男声', short: '小澈', emoji: '🎙️', desc: '低沉沉稳 · 电台感',
    engine: 'zh-CN-YunyangNeural', rate: '-10%', pitch: '-10Hz', file: 'che.mp3',
    sample: '这里是全息舱电台，我是小澈。今晚的夜色很安静，只放你喜欢的歌。',
    fpRate: 0.96, fpPitch: 0.72, lang: 'zh-CN', prefer: [/Yunyang|Yunxi|Yunjian|Kangkang/i],
  },
  nuo: {
    id: 'nuo', group: 'mandarin', name: '小糯 · 软萌童声', short: '小糯', emoji: '🍬', desc: '软糯轻快 · 小朋友',
    engine: 'zh-CN-YunxiaNeural', rate: '+4%', pitch: '+6Hz', file: 'nuo.mp3',
    sample: '嘿嘿，我是小糯！今天也要开开心心的呀，要听我唱首歌吗？',
    fpRate: 1.05, fpPitch: 1.46, lang: 'zh-CN', prefer: [/Xiaoyou|Yunxia|Yaoyao|Xiaoyi|女|Female/i],
  },
  ye: {
    id: 'ye', group: 'mandarin', name: '小夜 · 深夜电台', short: '小夜', emoji: '🌙', desc: '缓慢低沉 · 气声感',
    engine: 'zh-CN-YunjianNeural', rate: '-18%', pitch: '-14Hz', file: 'ye.mp3',
    sample: '夜深了，把音量调小一点。剩下的故事，就交给歌词吧。',
    fpRate: 0.86, fpPitch: 0.84, lang: 'zh-CN', prefer: [/Yunjian|Yunxi|Kangkang/i],
  },
  ran: {
    id: 'ran', group: 'mandarin', name: '小燃 · 热血少年', short: '小燃', emoji: '🔥', desc: '高能语速 · 超有精神',
    engine: 'zh-CN-YunjianNeural', rate: '+14%', pitch: '+8Hz', file: 'ran.mp3',
    sample: '嘿！我是小燃！能量满格！来一首最带劲的歌，把音量开到最大吧！',
    fpRate: 1.16, fpPitch: 1.14, lang: 'zh-CN', prefer: [/Yunjian|Yunyang|Yunxi|Xiaoyi/i],
  },
  xiaoyi: {
    id: 'xiaoyi', group: 'mandarin', name: '小艺 · 活泼少女', short: '小艺', emoji: '✨', desc: '清亮跳脱 · 元气少女',
    engine: 'zh-CN-XiaoyiNeural', rate: '+2%', pitch: '+4Hz', file: 'xiaoyi.mp3',
    sample: '嗨，我是小艺！今天想听歌、聊天，还是让我陪你玩点好玩的？说一声就行～',
    fpRate: 1.02, fpPitch: 1.22, lang: 'zh-CN', prefer: [/Xiaoyi|Xiaoxiao|Yaoyao|女|Female/i],
  },
  /* —— 方言（8 款 / 5 种：东北 / 陕西 / 川渝 / 粤语 / 台湾） —— */
  xiaobei: {
    id: 'xiaobei', group: 'dialect', region: '东北', name: '晓北 · 东北话', short: '晓北', emoji: '❄️', desc: '热情幽默 · 辽宁口音',
    engine: 'zh-CN-liaoning-XiaobeiNeural', rate: '+0%', pitch: '+0Hz', file: 'xiaobei.mp3',
    sample: '哎呀妈呀，你可算来啦！外头贼拉冷，快进屋暖和暖和，咱俩唠会儿嗑呗！',
    fpRate: 1.0, fpPitch: 1.0, lang: 'zh-CN', prefer: [/Xiaobei|liaoning|东北|Xiaoxiao|Xiaoyi/i],
  },
  xiaoni: {
    id: 'xiaoni', group: 'dialect', region: '陕西', name: '晓妮 · 陕西话', short: '晓妮', emoji: '🍜', desc: '爽利明亮 · 关中口音',
    engine: 'zh-CN-shaanxi-XiaoniNeural', rate: '+0%', pitch: '+0Hz', file: 'xiaoni.mp3',
    sample: '你吃咧没？今儿个天儿美得很，咱出去转一圈儿，咥碗面咋样？',
    fpRate: 1.0, fpPitch: 1.0, lang: 'zh-CN', prefer: [/Xiaoni|shaanxi|陕西|Xiaoxiao|Xiaoyi/i],
  },
  /* —— 川渝话（2 款 · 椒盐川普：Edge 通道暂无成都口音发音人，用川渝方言台词 + 韵律参数实现） —— */
  chuange: {
    id: 'chuange', group: 'dialect', region: '川渝', name: '川哥 · 川渝话', short: '川哥', emoji: '🫖', desc: '椒盐川普 · 江湖气',
    engine: 'zh-CN-YunjianNeural', rate: '-6%', pitch: '-4Hz', file: 'chuange.mp3',
    note: 'Edge 暂无成都口音发音人：本包用川渝方言台词 + 川普韵律',
    sample: '兄弟，我是川哥！莫慌，有啥子事慢慢说。听歌、换场景、摆龙门阵，我陪你，巴适得板！',
    fpRate: 0.95, fpPitch: 0.92, lang: 'zh-CN', prefer: [/Yunjian|Yunxi|Yunyang|Kangkang/i],
  },
  yaomei: {
    id: 'yaomei', group: 'dialect', region: '川渝', name: '幺妹 · 川渝话', short: '幺妹', emoji: '🌶️', desc: '椒盐川普 · 幺妹儿',
    engine: 'zh-CN-XiaoyiNeural', rate: '+2%', pitch: '+2Hz', file: 'yaomei.mp3',
    note: 'Edge 暂无成都口音发音人：本包用川渝方言台词 + 川普韵律',
    sample: '哎呀，你啷个才来嘛！我是幺妹，今天想听点啥子？要得，你说一声，我陪你摆龙门阵哈。',
    fpRate: 1.03, fpPitch: 1.10, lang: 'zh-CN', prefer: [/Xiaoyi|Xiaoxiao|Yaoyao|女|Female/i],
  },
  xiaoman: {
    id: 'xiaoman', group: 'dialect', region: '粤语', name: '晓曼 · 粤语', short: '晓曼', emoji: '🍵', desc: '亲切温和 · 粤语女声',
    engine: 'zh-HK-HiuMaanNeural', rate: '+0%', pitch: '+0Hz', file: 'xiaoman.mp3',
    sample: '你好呀，我係曉曼。今日過得點樣呀？想聽首歌，定係同我傾下偈？',
    fpRate: 1.0, fpPitch: 1.0, lang: 'zh-HK', prefer: [/HiuMaan|HiuGaai|WanLung|Sinji|香港|粵|粤/i],
  },
  wanlung: {
    id: 'wanlung', group: 'dialect', region: '粤语', name: '云龙 · 粤语男声', short: '云龙', emoji: '🎞️', desc: '沉稳亲切 · 粤语男声',
    engine: 'zh-HK-WanLungNeural', rate: '-2%', pitch: '-2Hz', file: 'wanlung.mp3',
    sample: '哈囉，我係雲龍。今晚咁靜，不如我陪你聽首歌，慢慢傾下計。',
    fpRate: 0.98, fpPitch: 0.9, lang: 'zh-HK', prefer: [/WanLung|HiuMaan|HiuGaai|香港|粵|粤/i],
  },
  xiaozhen: {
    id: 'xiaozhen', group: 'dialect', region: '台湾', name: '晓臻 · 台湾腔', short: '晓臻', emoji: '🧋', desc: '软糯亲切 · 台湾女声',
    engine: 'zh-TW-HsiaoChenNeural', rate: '+2%', pitch: '+2Hz', file: 'xiaozhen.mp3',
    sample: '嗨～我是曉臻！今天過得怎麼樣呀？要不要一起聊聊天、聽首歌呢？',
    fpRate: 1.02, fpPitch: 1.08, lang: 'zh-TW', prefer: [/HsiaoChen|HsiaoYu|HanHan|YunJhe|台灣|台湾/i],
  },
  yunjhe: {
    id: 'yunjhe', group: 'dialect', region: '台湾', name: '云哲 · 台湾腔男声', short: '云哲', emoji: '🛵', desc: '温和阳光 · 台湾男声',
    engine: 'zh-TW-YunJheNeural', rate: '+0%', pitch: '+0Hz', file: 'yunjhe.mp3',
    sample: '哈囉，我是雲哲。今天天氣超好的耶，要不要出去走走呀？',
    fpRate: 1.0, fpPitch: 1.0, lang: 'zh-TW', prefer: [/YunJhe|HsiaoChen|HsiaoYu|Zhiwei|台灣|台湾/i],
  },
};

/* ---------------- 全身 3D 形象 ---------------- */
/* ---------------- 语气（v1.6）：让播报有情绪，不是一腔平调 ----------------
   EMO_PROSODY 与 bridge/voicepacks.py 的 EMOTION_PROSODY 同表：情绪 → 语速% / 音调Hz / 音量% / 句间气口ms
   VOICE_TONE 是每个语音包的性格：dyn 表现力系数（同样情绪下小燃起伏大、小夜/小澈克制）、
   end 开心时的句尾收法、habit 普通话包短陈述句的口癖语气词（方言包台词自带语气词，不再叠加）。
   服务端 /tts 按同一套表改 rate/pitch/volume 合成；这里的表用于系统语音兜底、分句间隔、文本口吻层。
   v1.8：数值与 bridge/voicepacks.py 的 EMOTION_PROSODY 同步收小（语速叠加 +8→+3 等），避免播报比试听样音更急更「念稿」。 */
const EMO_PROSODY = {
  neutral:   { rate: 0,   pitch: 0,  vol: 0,   gap: 150 },
  happy:     { rate: 3,   pitch: 3,  vol: 5,   gap: 110 },
  sad:       { rate: -7,  pitch: -3, vol: -7,  gap: 280 },
  surprised: { rate: 5,   pitch: 4,  vol: 7,   gap: 100 },
  thinking:  { rate: -5,  pitch: -1, vol: -3,  gap: 240 },
  sleepy:    { rate: -12, pitch: -4, vol: -14, gap: 300 },
  angry:     { rate: 3,   pitch: 2,  vol: 10,  gap: 100 },
};
const VOICE_TONE = {
  xiaozhi:  { dyn: 1.0,  end: '！', habit: '' },
  nuan:     { dyn: 0.8,  end: '～', habit: '呀' },
  che:      { dyn: 0.6,  end: '。', habit: '' },
  nuo:      { dyn: 1.15, end: '～', habit: '啦' },
  ye:       { dyn: 0.5,  end: '…', habit: '' },
  ran:      { dyn: 1.3,  end: '！', habit: '' },
  xiaoyi:   { dyn: 1.15, end: '～', habit: '哦' },
  xiaobei:  { dyn: 1.2,  end: '！', habit: '' },
  xiaoni:   { dyn: 1.0,  end: '！', habit: '' },
  chuange:  { dyn: 1.1,  end: '！', habit: '' },
  yaomei:   { dyn: 1.15, end: '～', habit: '' },
  xiaoman:  { dyn: 0.85, end: '～', habit: '' },
  wanlung:  { dyn: 0.75, end: '。', habit: '' },
  xiaozhen: { dyn: 0.95, end: '～', habit: '' },
  yunjhe:   { dyn: 0.85, end: '。', habit: '' },
};
const TONE_DEFAULT = { dyn: 1.0, end: '！', habit: '' };

const AVATARS = {
  robot: { name: '小智 · 原版机器人', short: '小智', glyph: '智', emoji: '🤖', desc: '全身机甲 · 胸口能量核 / 天线' },
  cat:   { name: '喵酱 · 猫耳歌姬', short: '喵酱', glyph: '喵', emoji: '🐱', desc: '全身歌姬 · 猫耳 / 双马尾 / 猫尾' },
  astro: { name: '星仔 · 小宇航员', short: '星仔', glyph: '星', emoji: '🚀', desc: '全身宇航服 · 透明头盔 / 背包' },
  bun:   { name: '团团 · 团子精灵', short: '团团', glyph: '团', emoji: '🍡', desc: '全身团子 · 小短手 / 小短腿 / 叶子' },
  photo: { name: '我的照片 · 全身 3D', short: '照片', glyph: '我', emoji: '🖼️', desc: '照片生成全身 3D 人形 · 自动提取发色衣色' },
};
const DEFAULT_PHOTO_PALETTE = {
  hair: '#4b3a52', skin: '#ffdcc8', outfit: '#4f7cf7', outfit2: '#3b62d6',
  pants: '#27324d', shoes: '#f1f5ff',
};

/* 舱内歌单：原创歌词，每句 3.4s */
const TRACK_GAP = 3.4;
const TRACKS = [
  {
    kind: 'synth', id: 'synth-glass', title: '玻璃海', scene: 'moon', tag: '原创词 · 适合月夜场景',
    lines: [
      [0.0, '月光落在海面 像一块玻璃'],
      [3.4, '我把心事 折成透明的鱼'],
      [6.8, '潮水轻轻 推开夜的门'],
      [10.2, '你的名字 浮在浪尖上'],
      [13.6, '风把盐粒 撒进我的梦'],
      [17.0, '星星沉入 最深的海底'],
      [20.4, '这一刻世界 安静得发亮'],
      [23.8, '我听见光 游过我的窗'],
    ],
  },
  {
    kind: 'synth', id: 'synth-stardust', title: '星屑电车', scene: 'cyber', tag: '原创词 · 适合赛博场景',
    lines: [
      [0.0, '末班电车 穿过云的站台'],
      [3.4, '车窗上 落满细碎的星'],
      [6.8, '叮当作响 是夜的耳环'],
      [10.2, '谁把银河 折成了车票'],
      [13.6, '我数着光 一站又一站'],
      [17.0, '月亮在窗外 慢慢退后'],
      [20.4, '如果终点 是梦的入口'],
      [23.8, '请别叫醒 这节车厢'],
    ],
  },
  {
    kind: 'synth', id: 'synth-4am', title: '凌晨四点的风', scene: 'sunset', tag: '原创词 · 适合余晖场景',
    lines: [
      [0.0, '凌晨四点 风还没有睡'],
      [3.4, '它翻过窗 坐在我的桌边'],
      [6.8, '吹动纸页 和没写完的字'],
      [10.2, '也吹亮屏幕 微弱的蓝'],
      [13.6, '城市像一台 静音的机器'],
      [17.0, '只有心跳 还在认真工作'],
      [20.4, '我把疲惫 折成一只船'],
      [23.8, '放进风里 让它先走'],
    ],
  },
];
const TRACK_DURATION = TRACKS[0].lines.length * TRACK_GAP + 2.0;

/* ---------------- DOM ---------------- */
const stage = $('#stage');
const fx = $('#fx');
const connChip = $('#connChip');
const connText = $('#connText');
const sceneName = $('#sceneName');
const stateMeta = $('#stateMeta');
const brightMeta = $('#brightMeta');
const clockEl = $('#clock');
const dateEl = $('#date');
const bubble = $('#bubble');
const bubbleTag = $('#bubbleTag');
const bubbleText = $('#bubbleText');
const eyeL = $('#eyeL');
const eyeR = $('#eyeR');
const mouth = $('#mouth');
const avatarWrap = $('#avatarWrap');
const holoAvatar = $('#holoAvatar');
const rigAvatar = $('#rigAvatar');
const headPhoto = $('#headPhoto');
const photoCtx = headPhoto.getContext('2d');
const rigEyeL = $('#rigEyeL');
const rigEyeR = $('#rigEyeR');
const rigSmile = $('#rigSmile');
const castThumb = $('#castThumb');
const avatarNameTxt = $('#avatarNameTxt');
const openAvatarBtn = $('#openAvatarBtn');
const voiceSel = $('#voiceSel');
const voiceTryBtn = $('#voiceTryBtn');
const avatarModal = $('#avatarModal');
const avatarGrid = $('#avatarGrid');
const avatarClose = $('#avatarClose');
const avatarCancel = $('#avatarCancel');
const avatarApply = $('#avatarApply');
const avatarHint = $('#avatarHint');
const photoDrop = $('#photoDrop');
const photoFile = $('#photoFile');
const photoCutout = $('#photoCutout');
const photoCutInfo = $('#photoCutInfo');
const photoPreviewBox = $('#photoPreviewBox');
const photoPreview = $('#photoPreview');
const photoPrevCtx = photoPreview.getContext('2d');
const lyPrev = $('#lyPrev');
const lyCurBase = $('#lyCurBase');
const lyCurFill = $('#lyCurFill');
const lyNext = $('#lyNext');
const trackTitle = $('#trackTitle');
const trackSub = $('#trackSub');
const trackTime = $('#trackTime');
const waveEl = $('#wave');
const chatEl = $('#chat');
const toolLog = $('#toolLog');
const toolCount = $('#toolCount');
const statePill = $('#statePill');
const modeSel = $('#modeSel');
const bridgeBox = $('#bridgeBox');
const bridgeUrl = $('#bridgeUrl');
const connectBtn = $('#connectBtn');
const inputEl = $('#input');
const composer = $('#composer');
const micBtn = $('#micBtn');
const ttsChk = $('#ttsChk');
const voiceVolEl = $('#voiceVol');
const musicVolEl = $('#musicVol');
const voiceVolTxt = $('#voiceVolTxt');
const musicVolTxt = $('#musicVolTxt');
const demoBtn = $('#demoBtn');
const quickRow = $('#quickRow');
const sendBtn = composer.querySelector('.send-btn');
const toastEl = $('#toast');
const avatar3dCanvas = $('#avatar3d');
const preview3dCanvas = $('#preview3d');
const voiceEngineEl = $('#voiceEngine');
const voiceStatusRow = $('#voiceStatusRow');
const voiceDot = $('#voiceDot');
const pvName = $('#pvName');
const pvDesc = $('#pvDesc');

/* ---------------- 全身 3D 控制器 ---------------- */
let A3D = null;      // 主舞台
let PV3D = null;     // 换形象弹窗里的实时预览
let photoPalette = null;       // 当前照片形象的配色（发色/肤色/衣色）
let pendPhotoPalette = null;   // 弹窗里待应用的配色

/* ---------------- 运行时状态 ---------------- */
const state = {
  mode: 'mock',          // mock | bridge
  busy: false,
  state: 'idle',         // idle | listening | thinking | speaking | sleeping
  emotion: 'neutral',
  scene: 'aurora',
  brightness: 100,
  musicActive: false,
  musicPaused: false,
  trackIdx: 0,
  musicTime: 0,
  musicAt: 0,            // 上次把 musicTime 对齐到 performance.now() 的时刻（用于帧级插值）
  lyricIdx: -1,
  sleepPending: false,
  userName: localStorage.getItem('holo_user_name') || '',
  voice: 'xiaozhi',
  avatar: 'robot',
  voiceVol: 100,         // 人声 / 试听响度 0..100（v1.9，持久化到 holo_voice_vol）
  musicVol: 50,          // 放歌音量 0..100（v1.9；v2.0 起同时控制合成伴奏 / 曲库歌曲 / 本机歌曲）
  plFilter: '全部',      // v2.0 歌单当前分类
  plQuery: '',           // v2.0 歌单搜索词
  face: FACE.neutral,
  mouthOverride: 0,
  mouthOverrideAt: 0,
};

/* ---------------- 本机偏好存储（v1.9：设置全部记住） ---------------- */
const PREF = {
  get(k, d) {
    try { const v = localStorage.getItem('holo_' + k); return v == null ? d : v; } catch (e) { return d; }
  },
  set(k, v) {
    try { localStorage.setItem('holo_' + k, String(v)); } catch (e) { /* 隐私模式忽略 */ }
  },
  num(k, d, a, b) {
    const n = Number(this.get(k, d));
    return isFinite(n) ? clamp(n, a, b) : d;
  },
};

/* ---------------- 基础 UI ---------------- */
let toastTimer = null;
function toast(text) {
  toastEl.textContent = text;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2600);
}

function setState(s) {
  if (!STATE_CN[s]) return;
  // 放歌时钟：说话 / 思考 / 休眠时把时间定格，回到 idle 再从定格处继续
  if (state.musicActive && s !== state.state) {
    if (state.state === 'idle') state.musicTime = musicNow();
    else if (s === 'idle') state.musicAt = performance.now();
  }
  state.state = s;
  document.body.dataset.state = s;
  statePill.textContent = STATE_CN[s];
  stateMeta.textContent = s.toUpperCase();
  syncSinging();
  if (A3D) A3D.setState(s);
}

function setEmotion(e) {
  const f = FACE[e] || FACE.neutral;
  const rf = RIG_FACE[e] || RIG_FACE.neutral;
  state.emotion = FACE[e] ? e : 'neutral';
  state.face = f;
  eyeL.setAttribute('d', f.eyeL);
  eyeR.setAttribute('d', f.eyeR);
  mouth.setAttribute('d', f.mouth);
  rigEyeL.setAttribute('d', rf.eyeL);
  rigEyeR.setAttribute('d', rf.eyeR);
  rigSmile.setAttribute('d', rf.mouth);
  document.body.dataset.emotion = state.emotion;
  if (typeof ampShown === 'number' && ampShown >= 0) updateMouthVisual(ampShown);
  if (A3D) A3D.setEmotion(state.emotion);
}

function setScene(id, silent) {
  if (!SCENES[id]) return;
  state.scene = id;
  document.body.dataset.scene = id;
  sceneName.textContent = SCENES[id].name;
  const sc = SCENES[id];
  if (A3D) A3D.setTheme(sc.color, sc.color2);
  if (!A3D && state.avatar === 'photo' && typeof renderPhotoHead === 'function') renderPhotoHead();
  if (!silent) PREF.set('scene', id);
  if (!silent && !state.musicActive) toast('舱内场景 → ' + sc.name);
}

function setBrightness(v, silent) {
  const val = clamp(Math.round(Number(v) || 0), 20, 100);
  state.brightness = val;
  stage.style.filter = 'brightness(' + (val / 100) + ')';
  brightMeta.textContent = String(val);
  if (!silent) PREF.set('brightness', val);
  if (!silent && val <= 35) toast('已经比较暗了，看不太清可以让我「亮一点」');
}

let bubbleTimer = null;
function showBubble(text, tag) {
  clearTimeout(bubbleTimer);
  bubbleTag.textContent = tag || '小智';
  bubbleText.textContent = text;
  bubble.classList.add('show');
}
function hideBubble(delay) {
  clearTimeout(bubbleTimer);
  if (!delay) { bubble.classList.remove('show'); return; }
  bubbleTimer = setTimeout(() => bubble.classList.remove('show'), delay);
}

function addMsg(role, text, emotion) {
  const div = document.createElement('div');
  div.className = 'msg ' + role;
  if (role === 'ai') {
    const ava = document.createElement('span');
    ava.className = 'ava';
    ava.textContent = (AVATARS[state.avatar] || AVATARS.robot).glyph;
    const txt = document.createElement('div');
    txt.className = 'txt';
    txt.textContent = text;
    if (emotion) {
      const emo = document.createElement('span');
      emo.className = 'emo';
      emo.textContent = '#' + (EMOTION_CN[emotion] || emotion);
      txt.appendChild(emo);
    }
    div.appendChild(ava);
    div.appendChild(txt);
  } else {
    const txt = document.createElement('div');
    txt.className = 'txt';
    txt.textContent = text;
    div.appendChild(txt);
  }
  chatEl.appendChild(div);
  while (chatEl.children.length > 44) chatEl.removeChild(chatEl.firstChild);
  chatEl.scrollTop = chatEl.scrollHeight;
}

/* ---------------- MCP 工具日志 ---------------- */
let toolTotal = 0;
function addToolLog(name, args, ok) {
  const empty = toolLog.querySelector('.mcp-empty');
  if (empty) empty.remove();
  const line = document.createElement('div');
  line.className = 'tool-line' + (ok ? '' : ' err');
  const n = document.createElement('span');
  n.className = 't-name';
  n.textContent = name;
  const a = document.createElement('span');
  a.className = 't-args';
  let argStr = '{}';
  try { argStr = JSON.stringify(args || {}); } catch (e) { argStr = String(args); }
  a.textContent = argStr;
  const s = document.createElement('span');
  s.className = 't-ok';
  s.textContent = ok ? '✓ ' + (8 + Math.floor(Math.random() * 26)) + 'ms' : '✗ failed';
  line.appendChild(n); line.appendChild(a); line.appendChild(s);
  toolLog.appendChild(line);
  while (toolLog.children.length > 30) toolLog.removeChild(toolLog.firstChild);
  toolLog.scrollTop = toolLog.scrollHeight;
  toolTotal += 1;
  toolCount.textContent = String(toolTotal);
}

/* ---------------- v2.0 播放器：曲库歌曲 / 本机文件（<audio>） ----------------
   - 原创曲目（kind:'synth'）：沿用 WebAudio 现场合成伴奏 + 歌词逐字时钟
   - 曲库歌曲（kind:'lib'）/ 本机歌曲（kind:'local'）：用同一个 <audio> 播放，复用放歌舞台 / 口型 / 音量
   - 同一时间只响一种音源：播真实歌曲时停掉合成伴奏，播原创曲目时暂停 audio */
const PLAYER = { audio: null, srcFor: -1, errStreak: 0 };

function isAudioTrack() {
  const t = TRACKS[state.trackIdx];
  return !!t && (t.kind === 'lib' || t.kind === 'local' || t.kind === 'disk');
}

function trackDuration(t) {
  const tr = t || TRACKS[state.trackIdx];
  if (!tr) return 0;
  if (tr.kind === 'local' || tr.kind === 'disk') {
    const a = PLAYER.audio;
    if (a && PLAYER.srcFor === state.trackIdx && isFinite(a.duration) && a.duration > 0) return a.duration;
    return tr.dur || 0;
  }
  if (tr.kind === 'lib') return tr.dur || 0;
  return TRACK_DURATION;
}

function trackSubtitle(t) {
  if (!t) return '';
  if (t.kind === 'lib') return (t.artist || '') + ' · ' + (t.tag || '') + (t.license ? ' · ' + t.license : '');
  if (t.kind === 'local') return '我的音乐 · 本机文件';
  if (t.kind === 'disk') return (t.artist || '本机文件') + ' · ' + (t.lib || '本机曲库');
  return t.tag || '';
}

function fmtTime(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
}

function applyAudioVol() {
  const a = PLAYER.audio;
  if (!a) return;
  try { a.volume = clamp(state.musicVol, 0, 100) / 100; } catch (e) { /* ignore */ }
}

function playAudioSafe() {
  const a = PLAYER.audio;
  if (!a) return;
  try {
    const p = a.play();
    if (p && p.catch) p.catch((err) => {
      if (err && err.name === 'NotAllowedError') toast('点一下页面任意处，音乐就会响起来');
    });
  } catch (e) { /* ignore */ }
}

function ensureAudio() {
  if (PLAYER.audio) return PLAYER.audio;
  const a = new Audio();
  a.preload = 'auto';
  a.addEventListener('ended', () => {
    if (!state.musicActive || !isAudioTrack()) return;
    PLAYER.errStreak = 0;
    nextTrack();
  });
  a.addEventListener('error', () => {
    if (!state.musicActive || !isAudioTrack()) return;
    PLAYER.errStreak += 1;
    const t = TRACKS[state.trackIdx];
    console.warn('[player] audio error:', t && t.title, a.error && a.error.code);
    if (PLAYER.errStreak >= 3) { PLAYER.errStreak = 0; toast('连续几首都加载失败，先停一下'); stopMusic(); return; }
    toast('这首加载失败，跳到下一首');
    nextTrack();
  });
  a.addEventListener('loadedmetadata', () => {
    const t = TRACKS[state.trackIdx];
    if (t && (t.kind === 'local' || t.kind === 'disk') && isFinite(a.duration)) { t.dur = Math.round(a.duration); refreshPlaylistIfOpen(); }
    updateLyrics(musicNow());
    updateTrackTime();
  });
  PLAYER.audio = a;
  return a;
}

/* 放歌时钟：真实歌曲用 audio.currentTime；原创曲目沿用帧级插值 */
function musicNow() {
  if (!state.musicActive) return 0;
  if (isAudioTrack()) {
    const a = PLAYER.audio;
    return a ? (a.currentTime || 0) : 0;
  }
  if (state.musicPaused || state.state !== 'idle') return state.musicTime;
  return Math.min(TRACK_DURATION, state.musicTime + (performance.now() - state.musicAt) / 1000);
}

/* ---------------- 音乐 / 歌词 ---------------- */
function startTrack(idx) {
  const n = TRACKS.length;
  if (!n) return;
  if (EXT.active) stopExtListen(true);     // v2.1：开始放歌单里的歌时，退出系统伴唱
  state.trackIdx = ((idx % n) + n) % n;
  state.musicActive = true;
  state.musicPaused = false;
  state.musicTime = 0;
  state.musicAt = performance.now();
  state.lyricIdx = -2;          // 强制刷新
  state.sleepPending = false;
  const t = TRACKS[state.trackIdx];
  document.body.classList.add('music-on');
  document.body.classList.remove('music-paused');
  if (state.state === 'sleeping') setState('idle');

  if (t.kind === 'lib' || t.kind === 'local' || t.kind === 'disk') {
    /* 真实歌曲：停掉合成伴奏，用 <audio> 播 */
    musicHalt();
    const a = ensureAudio();
    if (PLAYER.srcFor !== state.trackIdx) {
      PLAYER.srcFor = state.trackIdx;
      a.src = t.file;
      try { a.load(); } catch (e) { /* ignore */ }
    } else {
      try { a.currentTime = 0; } catch (e) { /* ignore */ }
    }
    PLAYER.errStreak = 0;
    applyAudioVol();
    trackTitle.textContent = t.title;
    trackSub.textContent = trackSubtitle(t);
    updateLyrics(0);
    updateTrackTime();
    syncSinging();                // 正在放歌且未被打断时开始播放；说话中会先停，回 idle 自动续上
    refreshPlaylistIfOpen();
    return;
  }

  /* 原创合成曲目：原来的 WebAudio 现场伴奏 + 歌词逐字时钟 */
  const prevA = PLAYER.audio;
  if (prevA && !prevA.paused) { try { prevA.pause(); } catch (e) { /* ignore */ } }
  PLAYER.srcFor = -1;
  buildLyricSchedule(state.trackIdx);   // 预热这一首的逐字口型时间表
  musicRestart();                       // 伴奏换歌：停掉上一首，从 0 重排
  trackTitle.textContent = t.title;
  trackSub.textContent = t.tag;
  updateLyrics(0);
  updateTrackTime();
  syncSinging();
  refreshPlaylistIfOpen();
}

function stopMusic() {
  if (EXT.active) stopExtListen(true);     // v2.1：停止放歌同时退出系统伴唱
  state.musicActive = false;
  state.musicPaused = false;
  state.musicTime = 0;
  state.lyricIdx = -1;
  const a = PLAYER.audio;
  if (a) { try { a.pause(); a.currentTime = 0; } catch (e) { /* ignore */ } }
  PLAYER.srcFor = -1;
  document.body.classList.remove('music-on', 'music-paused');
  trackTitle.textContent = '舱内歌单 · 待播放';
  trackSub.textContent = '点右下角「歌单」选歌 · 或说「放首歌」';
  trackTime.textContent = '00:00';
  lyPrev.textContent = ''; lyCurBase.textContent = ''; lyCurFill.textContent = ''; lyNext.textContent = '';
  syncSinging();
  refreshPlaylistIfOpen();
}

function pauseMusic() {
  if (!state.musicActive) return;
  state.musicTime = musicNow();     // 定格在当前进度
  state.musicPaused = true;
  document.body.classList.add('music-paused');
  trackSub.textContent = '已暂停 · 说「继续」恢复播放';
  syncSinging();
  refreshPlaylistIfOpen();
}

function resumeMusic() {
  if (!state.musicActive) return;
  state.musicPaused = false;
  state.musicAt = performance.now();
  document.body.classList.remove('music-paused');
  trackSub.textContent = trackSubtitle(TRACKS[state.trackIdx]);
  syncSinging();
  refreshPlaylistIfOpen();
}

function nextTrack() {
  if (!state.musicActive) { startTrack(0); return; }
  startTrack(state.trackIdx + 1);
}

function prevTrack() {
  if (!state.musicActive) { startTrack(TRACKS.length - 1); return; }
  startTrack(state.trackIdx - 1);
}

function updateTrackTime() {
  const sec = Math.floor(isAudioTrack() ? musicNow() : state.musicTime);
  trackTime.textContent = fmtTime(sec);
}

function updateLyrics(mt) {
  if (!state.musicActive) return;
  const now = typeof mt === 'number' ? mt : musicNow();
  const tr = TRACKS[state.trackIdx];
  if (!tr) return;
  /* 曲库 / 本机歌曲：歌词区显示 歌名 / 歌手 / 分类·许可，填充条当进度用 */
  if (tr.kind === 'lib' || tr.kind === 'local' || tr.kind === 'disk') {
    if (state.lyricIdx !== -100) {
      state.lyricIdx = -100;
      lyPrev.textContent = tr.artist || '';
      lyCurBase.textContent = tr.title || '';
      lyCurFill.textContent = tr.title || '';
      lyNext.textContent = tr.kind === 'disk'
        ? ((tr.lib || '本机曲库') + ' · 本机文件')
        : (tr.kind === 'local' ? '我的音乐 · 本机文件' : ((tr.tag || '') + (tr.license ? ' · ' + tr.license : '')));
    }
    const dur = trackDuration(tr) || 1;
    lyCurFill.style.setProperty('--p', clamp(now / dur, 0, 1).toFixed(3));
    return;
  }
  const lines = tr.lines || [];
  let idx = -1;
  for (let i = 0; i < lines.length; i++) {
    if (now >= lines[i][0]) idx = i; else break;
  }
  if (idx !== state.lyricIdx) {
    state.lyricIdx = idx;
    lyPrev.textContent = idx > 0 ? lines[idx - 1][1] : '';
    lyCurBase.textContent = idx >= 0 ? lines[idx][1] : '♪';
    lyCurFill.textContent = idx >= 0 ? lines[idx][1] : '♪';
    lyNext.textContent = idx + 1 < lines.length ? lines[idx + 1][1] : '';
  }
  let p = 0;
  if (idx >= 0) {
    const start = lines[idx][0];
    const end = idx + 1 < lines.length ? lines[idx + 1][0] : TRACK_DURATION;
    p = clamp((now - start) / (end - start), 0, 1);
  }
  lyCurFill.style.setProperty('--p', p.toFixed(3));
}

function musicTick() {
  if (!state.musicActive || state.musicPaused || state.state !== 'idle') return;
  if (isAudioTrack()) {
    const now = musicNow();
    state.musicTime = now;
    updateLyrics(now);
    updateTrackTime();
    return;               // 播完由 audio 的 ended 事件切下一首
  }
  const t = musicNow();
  if (t >= TRACK_DURATION) {
    startTrack(state.trackIdx + 1);
    return;
  }
  state.musicTime = t;
  state.musicAt = performance.now();
  updateLyrics(t);
  updateTrackTime();
}

/* ---------------- 唱歌口型：按歌词音节切分的节奏包络 ----------------
   - 每句歌词按空格拆乐句，逐字（音节）排时值：句内音节等长略随机、句间留气口
   - 元音口型表：宽(展唇 +)/圆(收唇 −) 与开口度，让「啊 / 哦 / 咿」口型不一样
   - singEnvelope(mt) 返回 { amp, wide }：音节中间张开、音节之间收拢，长句末尾闭嘴换气 */
const VOWEL_TABLE = (() => {
  const raw = '月|-0.50,0.75 光|0.55,1.00 落|-0.55,0.82 在|0.55,0.95 海|0.50,0.95 面|0.45,0.90 像|0.55,0.95 一|0.65,0.55 块|0.40,0.88 玻|-0.55,0.80 璃|0.68,0.55 我|-0.60,0.85 把|0.60,1.00 心|0.62,0.60 事|0.50,0.60 折|0.20,0.75 成|0.20,0.78 透|-0.55,0.85 明|0.65,0.60 的|0.15,0.70 鱼|-0.55,0.68 潮|0.50,0.95 水|-0.30,0.82 轻|0.65,0.60 推|-0.20,0.85 开|0.55,0.95 夜|0.35,0.85 门|0.15,0.72 你|0.68,0.58 名|0.65,0.60 字|0.62,0.55 浮|-0.60,0.72 浪|0.55,0.98 尖|0.45,0.90 上|0.50,0.92 风|0.10,0.78 盐|0.50,0.92 粒|0.68,0.55 撒|0.60,1.00 进|0.65,0.60 梦|0.05,0.80 星|0.65,0.62 沉|0.15,0.72 入|-0.60,0.70 最|-0.25,0.85 深|0.15,0.75 底|0.66,0.58 这|0.20,0.75 刻|0.25,0.80 世|0.45,0.68 界|0.48,0.80 安|0.55,0.98 静|0.65,0.60 得|0.15,0.70 发|0.60,1.00 亮|0.55,0.95 听|0.65,0.62 见|0.45,0.90 游|-0.55,0.82 过|-0.55,0.85 窗|0.45,0.92 末|-0.58,0.82 班|0.55,0.95 电|0.40,0.88 车|0.25,0.80 穿|0.42,0.90 云|-0.45,0.72 站|0.55,0.95 台|0.50,0.95 满|0.55,0.95 细|0.68,0.55 碎|-0.25,0.82 叮|0.65,0.60 当|0.55,0.95 作|-0.55,0.82 响|0.55,0.95 是|0.45,0.66 耳|0.30,0.78 环|0.45,0.90 谁|-0.30,0.82 银|0.65,0.60 河|0.20,0.80 了|0.15,0.68 票|0.40,0.90 数|-0.60,0.70 着|0.20,0.72 又|-0.55,0.82 外|0.45,0.92 慢|0.55,0.95 退|-0.20,0.85 后|-0.55,0.85 如|-0.60,0.70 果|-0.55,0.85 终|-0.50,0.82 点|0.40,0.88 口|-0.55,0.85 请|0.65,0.60 别|0.50,0.82 叫|0.40,0.90 醒|0.65,0.62 节|0.48,0.80 厢|0.55,0.95 凌|0.65,0.60 晨|0.15,0.72 四|0.65,0.55 还|0.50,0.95 没|0.35,0.82 有|-0.55,0.82 睡|-0.30,0.82 它|0.60,1.00 翻|0.50,0.92 坐|-0.55,0.82 桌|-0.50,0.82 边|0.45,0.90 吹|-0.25,0.82 动|-0.50,0.85 纸|0.45,0.62 页|0.35,0.85 和|0.20,0.80 写|0.50,0.82 完|0.55,0.95 也|0.35,0.85 屏|0.65,0.60 幕|-0.60,0.72 微|0.40,0.78 弱|-0.50,0.82 蓝|0.55,0.95 城|0.20,0.78 市|0.45,0.66 音|0.65,0.60 机|0.66,0.56 器|0.66,0.56 只|0.45,0.62 跳|0.30,0.90 认|0.15,0.72 真|0.15,0.75 工|-0.50,0.82 疲|0.66,0.56 惫|0.35,0.82 船|0.42,0.90 放|0.55,0.95 里|0.68,0.55 让|0.55,0.95 先|0.42,0.90 走|-0.55,0.85';
  const m = {};
  raw.split(' ').forEach((it) => {
    const seg = it.split('|');
    if (seg.length !== 2) return;
    const v = seg[1].split(',');
    m[seg[0]] = [Number(v[0]), Number(v[1])];
  });
  return m;
})();
const LYRIC_SCHED = {};   // trackIdx -> [{ t0, t1, amp, wide }]
const SYLLABLE_RE = /[\u3400-\u9fffA-Za-z0-9]/;
const LYRIC_BEAT = 0.85;  // 一拍 0.85s：4 拍 = 一句歌词（3.4s）= 伴奏一小节；与 avatar3d.js 的舞台节拍一致

function hash01(str, seed) {
  let h = (seed || 0) * 2654435761 + 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  h ^= h >>> 13; h = Math.imul(h, 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

function buildLyricSchedule(ti) {
  if (LYRIC_SCHED[ti]) return LYRIC_SCHED[ti];
  const track = TRACKS[ti];
  const out = [];
  if (!track || !track.lines) { LYRIC_SCHED[ti] = out; return out; }
  const lines = track.lines;
  for (let i = 0; i < lines.length; i++) {
    const t0 = lines[i][0];
    const next = i + 1 < lines.length ? lines[i + 1][0] : TRACK_DURATION - 0.5;
    const dur = Math.max(1.0, next - t0);
    const phrases = String(lines[i][1]).split(/\s+/).filter(Boolean)
      .map((p) => Array.from(p).filter((ch) => SYLLABLE_RE.test(ch)))
      .filter((p) => p.length);
    const nSyl = phrases.reduce((a, p) => a + p.length, 0);
    if (!nSyl) continue;
    const singSpan = Math.min(dur * 0.88, Math.max(1.2, dur - 0.45));
    const gapN = Math.max(0, phrases.length - 1);
    const phraseGap = Math.min(0.38, dur * 0.08);
    const slot = clamp((singSpan - gapN * phraseGap) / nSyl, 0.15, 0.5);
    let cur = t0 + Math.min(0.16, dur * 0.05);   // 句首起唱略留空
    phrases.forEach((ph, pi) => {
      ph.forEach((ch, ci) => {
        const v = VOWEL_TABLE[ch];
        const h = hash01(ch + '|' + i + '|' + ci, 3);
        const h2 = hash01(ch + '#' + ci + '|' + i, 11);
        const wide = v ? v[0] : (h * 1.15 - 0.5);
        const amp = (v ? v[1] : 0.78 + h * 0.18) * (0.9 + 0.1 * h2);
        const len = slot * (ci === ph.length - 1 ? 1.04 : 0.9) * (0.94 + 0.1 * h2);
        out.push({ t0: cur, t1: cur + len, t: t0, w: wide, a: amp });
        cur += slot;
      });
      cur += phraseGap;
    });
  }
  LYRIC_SCHED[ti] = out;
  return out;
}

function singEnvelope(mt) {
  /* 真实歌曲（曲库 / 本机文件）：没有逐字音节表，按节拍 + 重音拍合成一个自然的对嘴律动 */
  const tr = TRACKS[state.trackIdx];
  if (tr && (tr.kind === 'lib' || tr.kind === 'local')) {
    const bt = Math.max(0, mt) / LYRIC_BEAT;
    const s = Math.abs(Math.sin(bt * Math.PI));
    const s2 = Math.abs(Math.sin(bt * Math.PI * 2 + 0.6));
    if (!tr.vocal) return { amp: clamp(0.05 + 0.08 * s, 0, 1), wide: 0 };
    return {
      amp: clamp(0.16 + 0.52 * Math.pow(s, 0.8) * (0.62 + 0.38 * s2), 0, 1),
      wide: clamp(-0.3 + 0.55 * Math.sin(bt * 1.7), -1, 1),
    };
  }
  const sched = LYRIC_SCHED[state.trackIdx] || buildLyricSchedule(state.trackIdx);
  if (!sched.length) return { amp: 0.03, wide: 0 };
  let cur = null;
  for (let i = 0; i < sched.length; i++) {
    const s = sched[i];
    if (s.t0 > mt) break;
    if (mt < s.t1) { cur = s; break; }
  }
  if (!cur) return { amp: 0.03, wide: 0 };     // 句尾 / 句间换气：闭嘴
  const u = clamp((mt - cur.t0) / Math.max(0.05, cur.t1 - cur.t0), 0, 1);
  const env = Math.pow(Math.sin(Math.PI * u), 0.62);           // 快起、保持、收口
  const edge = Math.min(1, Math.min(u, 1 - u) * 8);            // 音节交界收唇更快
  return { amp: clamp(cur.a * (0.24 + 0.76 * env) * (0.5 + 0.5 * edge), 0, 1), wide: cur.w };
}

/* ============================================================
   v1.9 伴奏引擎：WebAudio 离线实时合成（零素材、零外链、无版权问题）
   - 3 首歌各一套编曲：玻璃海=梦幻八音盒 / 星屑电车=合成波 / 凌晨四点的风=暖钢琴 lo-fi
   - 步进 0.425s（八分音符），一小节 8 步 = 3.4s = 一句歌词 = 4 拍（0.85s/拍）
   - 跟歌词共用 musicNow() 时钟：暂停 / 说话 / 停止 → 立即静音，回来从原进度续上
   - 伴奏音量走 state.musicVol（与 state.voiceVol 分开）
   ============================================================ */
const MUSIC_STEP = LYRIC_BEAT / 2;   // 0.425s
const MUSIC_BAR = LYRIC_BEAT * 4;    // 3.4s = 一句歌词
const MUSIC = {
  ctx: null, master: null, wet: null, analyser: null, comp: null,
  noise: null, live: [], timer: 0, running: false,
  anchor: null, anchorCtx: 0, anchorMt: 0, nextStep: 0,
  timeBuf: null, level: 0,
};

function mtof(m) { return 440 * Math.pow(2, (m - 69) / 12); }

/* 3 首歌的编曲：和弦（4 个音，MIDI）/ 根音 / 4 小节循环（每小节 = 一句歌词） */
const MUSIC_SONGS = [
  { // 《玻璃海》 梦幻八音盒 · F 大调
    style: 'dream',
    chords: [[53, 57, 60, 64], [48, 55, 59, 64], [50, 57, 60, 65], [46, 53, 57, 62]],
    roots: [41, 36, 38, 34],
  },
  { // 《星屑电车》 合成波 · E 小调
    style: 'synth',
    chords: [[52, 59, 64, 67], [48, 55, 60, 64], [43, 55, 59, 62], [50, 57, 62, 66]],
    roots: [40, 36, 31, 38],
  },
  { // 《凌晨四点的风》 暖钢琴 lo-fi · D 小调
    style: 'lofi',
    chords: [[50, 57, 60, 65], [43, 50, 53, 59], [48, 52, 55, 59], [45, 52, 55, 60]],
    roots: [38, 31, 36, 33],
  },
];

function mPluckEnv(ctx, when, peak, a, decay) {
  const g = ctx.createGain();
  const at = Math.max(0.002, a || 0.004), dc = Math.max(0.02, decay || 0.2);
  g.gain.setValueAtTime(0.0001, when);
  g.gain.linearRampToValueAtTime(Math.max(0.0002, peak), when + at);
  g.gain.exponentialRampToValueAtTime(0.0001, when + at + dc);
  return g;
}
function mPadEnv(ctx, when, peak, attack, sus, hold, release) {
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, when);
  g.gain.linearRampToValueAtTime(Math.max(0.0002, peak), when + Math.max(0.01, attack));
  g.gain.setTargetAtTime(Math.max(0.0002, peak * sus), when + Math.max(0.01, attack), 0.3);
  g.gain.setTargetAtTime(0.0001, when + Math.max(0.05, hold), Math.max(0.02, release / 3));
  return g;
}

/* 单音：type/freq/vol/env(pluck|pad)/decay|hold/lp/wet/end */
function mTone(ctx, when, o) {
  if (!MUSIC.master) return;
  const osc = ctx.createOscillator();
  osc.type = o.type || 'sine';
  if (Array.isArray(o.freq)) {
    osc.frequency.setValueAtTime(o.freq[0], when);
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, o.freq[1]), when + (o.glide || 0.09));
  } else {
    osc.frequency.setValueAtTime(o.freq, when);
  }
  if (o.detune) osc.detune.setValueAtTime(o.detune, when);
  let node = osc;
  if (o.lp) {
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass'; f.Q.value = o.q || 0.5;
    f.frequency.setValueAtTime(o.lp, when);
    if (o.lpEnd) f.frequency.exponentialRampToValueAtTime(Math.max(60, o.lpEnd), o.end || when + 0.25);
    osc.connect(f); node = f;
  }
  const g = (o.env === 'pad')
    ? mPadEnv(ctx, when, o.vol || 0.05, o.attack || 0.5, o.sus == null ? 0.55 : o.sus, o.hold || 2.5, o.release || 0.6)
    : mPluckEnv(ctx, when, o.vol || 0.05, o.attack || 0.005, o.decay || 0.2);
  node.connect(g);
  g.connect(MUSIC.master);
  if (o.wet) g.connect(MUSIC.wet);
  osc.start(when);
  osc.stop(o.end || when + 1);
  MUSIC.live.push(osc);
  osc.onended = () => {
    try { osc.disconnect(); } catch (e) { /* ignore */ }
    const i = MUSIC.live.indexOf(osc);
    if (i >= 0) MUSIC.live.splice(i, 1);
  };
}

/* 噪声打击/沙锤/黑胶底噪 */
function mNoise(ctx, when, o) {
  if (!MUSIC.master) return;
  if (!MUSIC.noise) {
    const len = Math.floor(ctx.sampleRate * 0.6);
    const b = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = b.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    MUSIC.noise = b;
  }
  const decay = o.decay || 0.05;
  const src = ctx.createBufferSource();
  src.buffer = MUSIC.noise;
  const f = ctx.createBiquadFilter();
  f.type = o.type || 'highpass';
  f.frequency.setValueAtTime(o.freq || 6000, when);
  f.Q.value = o.q || 0.7;
  const g = mPluckEnv(ctx, when, o.vol || 0.05, o.attack || 0.002, decay);
  src.connect(f); f.connect(g); g.connect(MUSIC.master);
  if (o.wet) g.connect(MUSIC.wet);
  src.start(when, 0);
  src.stop(when + decay + 0.08);
  MUSIC.live.push(src);
  src.onended = () => {
    try { src.disconnect(); } catch (e) { /* ignore */ }
    const i = MUSIC.live.indexOf(src);
    if (i >= 0) MUSIC.live.splice(i, 1);
  };
}

function musicInit(ctx) {
  const master = ctx.createGain();
  master.gain.value = 1;
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -18; comp.knee.value = 18; comp.ratio.value = 3;
  comp.attack.value = 0.01; comp.release.value = 0.22;
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 512;
  master.connect(comp); comp.connect(analyser); analyser.connect(ctx.destination);
  /* 小混响：给八音盒 / 钢琴 / pad 一点空间感 */
  const wetIn = ctx.createGain();
  wetIn.gain.value = 0.6;
  const conv = ctx.createConvolver();
  const len = Math.max(512, Math.floor(ctx.sampleRate * 1.6));
  const ir = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = ir.getChannelData(ch);
    for (let i = 0; i < len; i++) {
      const tt = i / ctx.sampleRate;
      d[i] = tt < 0.02 ? 0 : (Math.random() * 2 - 1) * Math.exp(-tt * 3.4) * 0.5;
    }
  }
  conv.buffer = ir;
  wetIn.connect(conv); conv.connect(master);
  MUSIC.ctx = ctx; MUSIC.master = master; MUSIC.comp = comp; MUSIC.analyser = analyser; MUSIC.wet = wetIn;
  MUSIC.timeBuf = new Uint8Array(analyser.fftSize);
  applyMusicGain();
}

/* 伴奏音量：0..100 → 主增益（平方略缓，低音量也听得清） */
function applyMusicGain() {
  if (!MUSIC.master) return;
  const v = clamp(state.musicVol, 0, 100) / 100;
  MUSIC.master.gain.value = 0.95 * Math.pow(v, 1.15);
}

/* 排一个小节里的一步（absStep 为全局八分音符序号） */
function musicStep(ctx, when, absStep) {
  const song = MUSIC_SONGS[state.trackIdx] || MUSIC_SONGS[0];
  const inBar = absStep % 8;
  const bar = Math.floor(absStep / 8);
  const ci = bar % song.chords.length;
  const chord = song.chords[ci];
  const root = song.roots[ci];
  const half = MUSIC_STEP / 2;

  if (song.style === 'dream') {
    /* —— 《玻璃海》：梦幻八音盒 —— */
    if (inBar === 0) {
      for (let i = 0; i < chord.length; i++) {
        mTone(ctx, when, { type: 'triangle', freq: mtof(chord[i]), end: when + MUSIC_BAR + 0.5, env: 'pad', vol: 0.040 - i * 0.003, attack: 0.7, sus: 0.6, hold: MUSIC_BAR - 0.35, release: 0.7, lp: 950, detune: (i - 1.5) * 3, wet: true });
      }
      mTone(ctx, when, { type: 'sine', freq: mtof(root + 12), end: when + MUSIC_BAR + 0.3, env: 'pad', vol: 0.075, attack: 0.3, sus: 0.55, hold: MUSIC_BAR - 0.6, release: 0.7, lp: 260 });
      mTone(ctx, when, { type: 'sine', freq: mtof(root), end: when + MUSIC_BAR + 0.2, env: 'pad', vol: 0.06, attack: 0.25, sus: 0.5, hold: MUSIC_BAR - 0.7, release: 0.6 });
    }
    /* 八音盒琶音：每个八分音符一颗，轻脆带混响 */
    const arp = [chord[1] + 12, chord[2] + 12, chord[3] + 12, chord[2] + 12, chord[1] + 12, chord[2] + 12, chord[3] + 12, chord[1] + 12];
    const av = [0.085, 0.042, 0.062, 0.036, 0.075, 0.036, 0.058, 0.044];
    mTone(ctx, when, { type: 'sine', freq: mtof(arp[inBar]), end: when + 0.5, vol: av[inBar], attack: 0.005, decay: 0.36, lp: 3400, wet: true });
    /* 轻鼓：底鼓 0 / 5 步，轻 hat 2 / 6 步，细沙锤每步 */
    if (inBar === 0 || inBar === 5) mTone(ctx, when, { type: 'sine', freq: [112, 45], glide: 0.1, end: when + 0.34, vol: 0.34, attack: 0.004, decay: 0.24 });
    if (inBar === 2 || inBar === 6) mNoise(ctx, when, { freq: 7200, vol: 0.045, decay: 0.05 });
    mNoise(ctx, when, { freq: 5200, vol: 0.013, decay: 0.028 });
    return;
  }

  if (song.style === 'synth') {
    /* —— 《星屑电车》：合成波 —— */
    if (inBar === 0) {
      for (let i = 0; i < chord.length; i++) {
        mTone(ctx, when, { type: 'sawtooth', freq: mtof(chord[i]), end: when + MUSIC_BAR + 0.3, env: 'pad', vol: 0.018, attack: 0.35, sus: 0.55, hold: MUSIC_BAR - 0.4, release: 0.5, lp: 760, q: 1.2, detune: (i - 1.5) * 4, wet: true });
      }
    }
    /* 低音推进：八分音符锯齿，反拍高八度 */
    mTone(ctx, when, { type: 'sawtooth', freq: mtof(root + (inBar % 2 ? 12 : 0)), end: when + 0.3, vol: inBar % 2 ? 0.07 : 0.12, attack: 0.004, decay: 0.2, lp: 520, q: 2 });
    /* 十六分琶音 */
    const seq = [chord[0] + 24, chord[1] + 24, chord[2] + 24, chord[3] + 24, chord[2] + 24, chord[1] + 24];
    const na = seq[(absStep * 2) % seq.length], nb = seq[(absStep * 2 + 1) % seq.length];
    mTone(ctx, when, { type: 'sawtooth', freq: mtof(na), end: when + 0.24, vol: 0.05, attack: 0.003, decay: 0.15, lp: 2800, lpEnd: 700, q: 2.2, wet: true });
    mTone(ctx, when + half, { type: 'sawtooth', freq: mtof(nb), end: when + half + 0.24, vol: 0.036, attack: 0.003, decay: 0.13, lp: 2400, lpEnd: 650, q: 2.2, wet: true });
    /* 鼓组：四拍底鼓 / 2·6 军鼓 / 反拍开镲 */
    if (inBar % 2 === 0) mTone(ctx, when, { type: 'sine', freq: [128, 44], glide: 0.09, end: when + 0.34, vol: 0.5, attack: 0.004, decay: 0.22 });
    if (inBar === 2 || inBar === 6) {
      mNoise(ctx, when, { type: 'bandpass', freq: 1900, q: 0.8, vol: 0.15, decay: 0.13 });
      mTone(ctx, when, { type: 'triangle', freq: 190, end: when + 0.12, vol: 0.07, attack: 0.002, decay: 0.08 });
    }
    if (inBar % 2 === 1) mNoise(ctx, when, { freq: 7800, vol: 0.06, decay: inBar === 3 || inBar === 7 ? 0.1 : 0.035 });
    return;
  }

  /* —— 《凌晨四点的风》：暖钢琴 lo-fi —— */
  if (inBar === 0) {
    mTone(ctx, when, { type: 'sine', freq: mtof(root), end: when + 1.9, env: 'pad', vol: 0.11, attack: 0.02, sus: 0.5, hold: 1.3, release: 0.45 });
  }
  if (inBar === 4) {
    mTone(ctx, when, { type: 'sine', freq: mtof(root + 7), end: when + 1.6, env: 'pad', vol: 0.085, attack: 0.02, sus: 0.45, hold: 1.0, release: 0.4 });
  }
  /* 电钢琴和弦：0 / 3 / 4 / 6 步轻扫（错开 14ms 像手指滚过琴键） */
  if (inBar === 0 || inBar === 3 || inBar === 4 || inBar === 6) {
    for (let i = 0; i < chord.length; i++) {
      mTone(ctx, when + i * 0.014, { type: 'triangle', freq: mtof(chord[i] + 12), end: when + 1.3, vol: inBar === 0 ? 0.05 : 0.03, attack: 0.008, decay: 0.9, lp: 1700, wet: true });
      if (inBar === 0 && (i === 0 || i === 2)) mTone(ctx, when + i * 0.014, { type: 'sine', freq: mtof(chord[i] + 12), end: when + 1.2, vol: 0.034, attack: 0.01, decay: 0.8 });
    }
  }
  /* 鼓：懒散底鼓 0 / 5，边击 4，hat 2 / 6 / 7 */
  if (inBar === 0 || inBar === 5) mTone(ctx, when, { type: 'sine', freq: [100, 42], glide: 0.1, end: when + 0.34, vol: 0.4, attack: 0.004, decay: 0.24 });
  if (inBar === 4) mNoise(ctx, when, { type: 'bandpass', freq: 2500, q: 1.2, vol: 0.07, decay: 0.035 });
  if (inBar === 2 || inBar === 6 || inBar === 7) mNoise(ctx, when, { freq: 6400, vol: 0.032, decay: 0.035 });
  /* 黑胶底噪 + 偶发爆点 */
  mNoise(ctx, when, { type: 'bandpass', freq: 3200, q: 0.5, vol: 0.007, decay: 0.08 });
  if (hash01('crackle' + absStep, 5) > 0.87) mNoise(ctx, when + 0.12, { type: 'bandpass', freq: 2200, q: 1.5, vol: 0.03, decay: 0.02 });
}

function musicKill() {
  const live = MUSIC.live;
  MUSIC.live = [];
  for (const s of live) {
    try { s.onended = null; } catch (e) { /* ignore */ }
    try { s.stop(); } catch (e) { /* ignore */ }
    try { s.disconnect(); } catch (e) { /* ignore */ }
  }
  MUSIC.nextStep = 0;
}

/* 换歌 / 从头重放：停掉已排的音符并让 pump 重新对齐 */
function musicRestart() {
  musicKill();
  MUSIC.anchor = null;
}

function musicResume() {
  const ctx = getAudioCtx();
  if (!ctx) return;
  if (!MUSIC.master) musicInit(ctx);
  resumeAudioCtx();
  if (MUSIC.running) return;
  MUSIC.running = true;
  MUSIC.anchor = null;
  if (!MUSIC.timer) MUSIC.timer = setInterval(musicPump, 60);
  musicPump();
}

function musicHalt() {
  MUSIC.running = false;
  if (MUSIC.timer) { clearInterval(MUSIC.timer); MUSIC.timer = 0; }
  MUSIC.anchor = null;
  musicKill();
  MUSIC.level = 0;
}

/* 提前 0.45s 排程：按 musicNow() 把时间映射到 AudioContext 时钟 */
function musicPump() {
  if (!MUSIC.running || !MUSIC.master) return;
  if (!isSinging()) return;
  const ctx = MUSIC.ctx;
  if (!ctx || ctx.state !== 'running') return;
  const mt = musicNow();
  if (mt >= TRACK_DURATION - 0.05) return;
  if (MUSIC.anchor == null) {
    MUSIC.anchor = ctx.currentTime + 0.07;
    MUSIC.anchorMt = mt;
    MUSIC.nextStep = Math.ceil(mt / MUSIC_STEP - 1e-6);
  }
  const horizon = mt + 0.45;
  let guard = 0;
  while (MUSIC.nextStep * MUSIC_STEP < horizon && guard++ < 16) {
    const st = MUSIC.nextStep++;
    const when = MUSIC.anchor + st * MUSIC_STEP - MUSIC.anchorMt;
    if (when < ctx.currentTime - 0.03) continue;      // 迟到太多就不补了
    try { musicStep(ctx, when, st); } catch (e) { /* 单个音符失败不影响整首 */ }
  }
  /* 电平（自检 / 调试用） */
  if (MUSIC.analyser) {
    if (!MUSIC.timeBuf || MUSIC.timeBuf.length !== MUSIC.analyser.fftSize) MUSIC.timeBuf = new Uint8Array(MUSIC.analyser.fftSize);
    MUSIC.analyser.getByteTimeDomainData(MUSIC.timeBuf);
    let mx = 0;
    for (let i = 0; i < MUSIC.timeBuf.length; i++) {
      const v = Math.abs(MUSIC.timeBuf[i] - 128) / 128;
      if (v > mx) mx = v;
    }
    MUSIC.level = mx;
  }
}

/* ---------------- 音量（v1.9）：人声 / 伴奏分开调，记忆到本机 ---------------- */
function voiceGainValue() {
  return Math.pow(clamp(state.voiceVol, 0, 100) / 100, 1.3);
}
function setVoiceVol(v, silent) {
  const val = clamp(Math.round(Number(v) || 0), 0, 100);
  state.voiceVol = val;
  PREF.set('voice_vol', val);
  if (TTS.out) { try { TTS.out.gain.value = voiceGainValue(); } catch (e) { /* ignore */ } }
  if (voiceVolEl) voiceVolEl.value = String(val);
  if (voiceVolTxt) voiceVolTxt.textContent = String(val);
  if (!silent) toast('人声音量 → ' + val + '%');
  return val;
}
function setMusicVol(v, silent) {
  const val = clamp(Math.round(Number(v) || 0), 0, 100);
  state.musicVol = val;
  PREF.set('music_vol', val);
  applyMusicGain();
  applyAudioVol();
  if (musicVolEl) musicVolEl.value = String(val);
  if (musicVolTxt) musicVolTxt.textContent = String(val);
  if (!silent) toast('音乐音量 → ' + val + '%');
  return val;
}

/* ---------------- v2.1 系统伴唱：跟随音乐软件 / 任意外部声音 ----------------
   在网易云音乐、QQ 音乐、网页音乐、B 站等任意软件里放歌，本页通过浏览器「共享系统声音」
   （getDisplayMedia，仅电脑 Chrome / Edge）拿到音频流，用 AnalyserNode 实时提取：
     - 响度包络 → 口型开合（amp）
     - 频谱高中低频占比 → 元音宽 / 圆（wide）
     - 低频起音检测（底鼓）→ 节拍脉冲（重拍，喂给 A3D.setBeat 的 accent）与节拍时钟
   外部音乐本身由音乐软件播放，本页不重新出声、也不上传任何声音数据；退出伴唱 / 开始放歌单歌曲即停 */
const EXT = {
  active: false, stream: null, src: null, analyser: null, timeBuf: null, freqBuf: null,
  amp: 0, wide: 0, beatPulse: 0, beatSec: 0, lastT: 0, raf: 0, lastBeat: 0, lowAvg: 0,
  tempo: 0.85, demo: false, demoNodes: [], label: '系统声音',
};

function updateExtUI() {
  if (!EXT.active) return;
  document.body.classList.add('music-on');
  trackTitle.textContent = '系统伴唱 · ' + (EXT.demo ? '测试音源' : '跟随外部音乐');
  trackSub.textContent = EXT.demo ? '合成节拍测试（自检用）· 再点一次「系统伴唱」停止' : '在音乐软件里放歌，全息舱跟着节拍和声音动 · 再点一次「系统伴唱」停止';
  trackTime.textContent = 'LIVE';
  if (extBtn) { extBtn.textContent = '停止系统伴唱'; extBtn.classList.add('on'); }
  if (extChip) extChip.classList.add('on');
}

/* 歌词区：系统伴唱时显示「系统伴唱」+ 随能量跳动的填充条 */
function updateExtLyrics() {
  if (state.lyricIdx !== -200) {
    state.lyricIdx = -200;
    lyPrev.textContent = '跟随 · ' + (EXT.demo ? '测试音源' : '外部音乐');
    lyCurBase.textContent = '系统伴唱';
    lyCurFill.textContent = '系统伴唱';
    lyNext.textContent = '在音乐软件里放歌 · 全息舱跟着节拍和声音动';
  }
  lyCurFill.style.setProperty('--p', clamp(EXT.amp * 0.86 + EXT.beatPulse * 0.14, 0, 1).toFixed(3));
}

function extTickLoop() {
  const step = (ts) => {
    if (!EXT.active || !EXT.analyser) return;
    const t = ts * 0.001;
    const dt = EXT.lastT ? Math.min(0.1, Math.max(0.004, t - EXT.lastT)) : 0.016;
    EXT.lastT = t;
    const an = EXT.analyser;
    an.getByteTimeDomainData(EXT.timeBuf);
    let sum = 0;
    for (let i = 0; i < EXT.timeBuf.length; i++) {
      const x = (EXT.timeBuf[i] - 128) / 128;
      sum += x * x;
    }
    const rms = Math.sqrt(sum / EXT.timeBuf.length);
    const ampNow = clamp(rms * 4.2, 0, 1);
    EXT.amp += (ampNow - EXT.amp) * Math.min(1, dt * 18);
    an.getByteFrequencyData(EXT.freqBuf);
    const buf = EXT.freqBuf;
    const binHz = an.context.sampleRate / an.fftSize;
    let bassSum = 0, bassN = 0, loSum = 0, loN = 0, hiSum = 0, hiN = 0;
    for (let i = 1; i < buf.length; i++) {
      const hz = i * binHz;
      if (hz > 4500) break;
      const v = buf[i];
      if (hz < 160) { bassSum += v; bassN += 1; }
      else if (hz < 900) { loSum += v; loN += 1; }
      else { hiSum += v; hiN += 1; }
    }
    const bassLv = bassN ? bassSum / (bassN * 255) : 0;
    const loLv = loN ? loSum / (loN * 255) : 0;
    const hiLv = hiN ? hiSum / (hiN * 255) : 0;
    /* 元音口型：中高频占比 → 展唇 / 圆唇（与说话口型同一套「高/低频能量差」思路） */
    const tot = hiLv + loLv;
    if (tot > 0.03) {
      const r = (hiLv - loLv) / tot;
      EXT.wide += (clamp(r * 2.6, -1, 1) - EXT.wide) * Math.min(1, dt * 6);
    } else {
      EXT.wide += (0 - EXT.wide) * Math.min(1, dt * 6);
    }
    /* 低频起音检测：底鼓 / 重拍 → 节拍脉冲 */
    EXT.lowAvg += (bassLv - EXT.lowAvg) * Math.min(1, dt * 4.5);
    if (bassLv > EXT.lowAvg * 1.35 + 0.05 && t - EXT.lastBeat > 0.24 && EXT.amp > 0.06) {
      if (EXT.lastBeat) {
        const gap = clamp(t - EXT.lastBeat, 0.32, 1.3);
        EXT.tempo += (gap - EXT.tempo) * 0.25;
      }
      EXT.lastBeat = t;
      EXT.beatPulse = 1;
    }
    EXT.beatPulse = Math.max(0, EXT.beatPulse - dt * 3.2);
    EXT.beatSec = (EXT.beatSec + dt) % 3600;
    if (state.state === 'idle') updateExtLyrics();
    EXT.raf = requestAnimationFrame(step);
  };
  cancelAnimationFrame(EXT.raf || 0);
  EXT.raf = requestAnimationFrame(step);
}

/* 把一个带音轨的 MediaStream 接到分析器上并进入伴唱态（startExtListen 与自检共用） */
function attachExtStream(stream, label, opts) {
  const audioTrack = stream && stream.getAudioTracks ? stream.getAudioTracks()[0] : null;
  if (!audioTrack) return false;
  const ctx = getAudioCtx();
  if (!ctx) { toast('当前浏览器不支持 WebAudio，无法系统伴唱'); return false; }
  resumeAudioCtx();
  if (state.musicActive) stopMusic();
  const src = ctx.createMediaStreamSource(new MediaStream([audioTrack]));
  const an = ctx.createAnalyser();
  an.fftSize = 1024;
  an.smoothingTimeConstant = 0.7;
  src.connect(an);           // 只分析与显示：不接 destination，外部音乐仍由音乐软件自己出声
  EXT.stream = stream;
  EXT.src = src;
  EXT.analyser = an;
  EXT.timeBuf = new Uint8Array(an.fftSize);
  EXT.freqBuf = new Uint8Array(an.frequencyBinCount);
  EXT.active = true;
  EXT.demo = !!(opts && opts.demo);
  EXT.label = label || '系统声音';
  EXT.amp = 0; EXT.wide = 0; EXT.beatPulse = 0; EXT.beatSec = 0; EXT.lastT = 0; EXT.lastBeat = 0; EXT.lowAvg = 0; EXT.tempo = 0.85;
  audioTrack.addEventListener('ended', () => { if (EXT.active) stopExtListen(false); });
  state.lyricIdx = -201;      // 强制刷新歌词区
  document.body.classList.add('ext-on');
  if (state.state !== 'idle' && state.state !== 'sleeping') setState('idle');
  if (state.state === 'sleeping') setState('idle');
  syncSinging();
  updateExtUI();
  updateExtLyrics();
  extTickLoop();
  return true;
}

async function startExtListen() {
  if (EXT.active) { stopExtListen(false); return true; }
  const md = navigator.mediaDevices;
  if (!md || typeof md.getDisplayMedia !== 'function') {
    toast('当前浏览器不支持系统声音采集：请用电脑版 Chrome / Edge 打开本页');
    return false;
  }
  let stream;
  try {
    stream = await md.getDisplayMedia({
      video: true,
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
      systemAudio: 'include',
    });
  } catch (e) {
    if (e && e.name === 'NotAllowedError') toast('已取消系统伴唱（需要点分享，并勾选「分享音频 / 系统音频」）');
    else toast('无法开启系统伴唱：' + ((e && e.message) || e));
    return false;
  }
  if (!stream.getAudioTracks || !stream.getAudioTracks().length) {
    try { stream.getTracks().forEach((tk) => tk.stop()); } catch (e) { /* ignore */ }
    toast('这次分享没有带声音：请选「整个屏幕」或某个标签页，并勾选「分享系统音频 / 标签页音频」');
    return false;
  }
  const ok = attachExtStream(stream, '系统声音', {});
  if (!ok) {
    try { stream.getTracks().forEach((tk) => tk.stop()); } catch (e) { /* ignore */ }
    toast('这个音源无法分析（可能被浏览器占用了），换个来源再试');
  }
  return ok;
}

function stopExtListen(silent) {
  const was = EXT.active || !!EXT.stream;
  cancelAnimationFrame(EXT.raf || 0);
  EXT.raf = 0;
  try { if (EXT.stream) EXT.stream.getTracks().forEach((tk) => { try { tk.stop(); } catch (e) { /* ignore */ } }); } catch (e) { /* ignore */ }
  (EXT.demoNodes || []).forEach((n) => {
    try { if (n.stop) n.stop(); } catch (e) { /* ignore */ }
    try { if (n.disconnect) n.disconnect(); } catch (e) { /* ignore */ }
  });
  try { if (EXT.src) EXT.src.disconnect(); } catch (e) { /* ignore */ }
  try { if (EXT.analyser) EXT.analyser.disconnect(); } catch (e) { /* ignore */ }
  EXT.stream = null; EXT.src = null; EXT.analyser = null; EXT.timeBuf = null; EXT.freqBuf = null; EXT.demoNodes = [];
  EXT.active = false; EXT.demo = false; EXT.amp = 0; EXT.wide = 0; EXT.beatPulse = 0; EXT.beatSec = 0; EXT.lastT = 0; EXT.lastBeat = 0; EXT.lowAvg = 0;
  document.body.classList.remove('ext-on');
  syncSinging();
  if (!state.musicActive) {
    document.body.classList.remove('music-on', 'music-paused');
    if (state.lyricIdx === -200) state.lyricIdx = -1;
    trackTitle.textContent = '舱内歌单 · 待播放';
    trackSub.textContent = '点右下角「歌单」选歌 · 或说「放首歌」';
    trackTime.textContent = '00:00';
    lyPrev.textContent = ''; lyCurBase.textContent = ''; lyCurFill.textContent = ''; lyNext.textContent = '';
  }
  if (extBtn) { extBtn.textContent = '开启系统伴唱'; extBtn.classList.remove('on'); }
  if (extChip) extChip.classList.remove('on');
  if (was && !silent) toast('已退出系统伴唱');
}

function toggleExtListen() {
  return startExtListen();
}

/* ---------------- v2.0 曲名 / 歌手匹配（点歌与「我喜欢…」共用） ---------------- */
function normText(s) {
  return String(s || '').toLowerCase().replace(/[\s《》「」『』“”"'‘’·•\-_—–/\\()（）\[\]【】,，.。!！?？:：;；~～]/g, '');
}
/* 按歌名 / 歌手找曲目：歌名优先、命中更长者优先；allowLocal=false 时忽略本机歌曲（blob 地址刷新即失效） */
function findTrackByText(text, allowLocal) {
  const q = normText(text);
  if (!q) return -1;
  let best = -1, score = 0;
  TRACKS.forEach((t, i) => {
    if (!allowLocal && t.kind === 'local') return;
    const check = (raw, weight) => {
      const n = normText(raw);
      if (n.length < 3) return;
      if (q.includes(n)) { const s = weight + n.length; if (s > score) { score = s; best = i; } }
      else if (q.length >= 3 && n.includes(q)) { const s = weight + q.length - 1; if (s > score) { score = s; best = i; } }
    };
    check(t.title, 100);
    check(t.artist, 40);
  });
  return best;
}

/* 按口语里的风格词挑候选池（返回 TRACKS 索引数组）：流行 / 合成器 / 轻快 / 放松 / 器乐 / 随便来一首 */
function pickSongPool(noSpace) {
  const lib = [];
  TRACKS.forEach((t, i) => { if (t.kind === 'lib') lib.push({ t, i }); });
  const tagPool = (tag) => lib.filter((x) => x.t.tag === tag).map((x) => x.i);
  if (/流行|人声|唱的|唱歌|英文|英语|外文|vocal/i.test(noSpace)) {
    const v = lib.filter((x) => x.t.vocal).map((x) => x.i);
    if (v.length) return v;
  }
  if (/合成器|电音|蹦迪|舞曲|disco/i.test(noSpace)) { const p = tagPool('合成器流行'); if (p.length) return p; }
  if (/轻快|欢快|开心|阳光|明亮|元气/.test(noSpace)) { const p = tagPool('轻快器乐'); if (p.length) return p; }
  if (/放松|安静|睡前|舒缓|轻柔|治愈|发呆/.test(noSpace)) { const p = tagPool('放松器乐'); if (p.length) return p; }
  if (/器乐|纯音乐|没人声|纯伴奏/.test(noSpace)) { const p = lib.filter((x) => !x.t.vocal).map((x) => x.i); if (p.length) return p; }
  if (/随机|随便|任意|来点|换换口味/.test(noSpace)) return lib.map((x) => x.i);
  return [];
}

/* ---------------- 「我喜欢…」偏好记忆（v1.9，v2.0 起按曲目 id 记） ---------------- */
function loadFav() {
  try { return JSON.parse(localStorage.getItem('holo_fav') || 'null') || {}; } catch (e) { return {}; }
}
function saveFav(patch) {
  const cur = loadFav();
  const nx = Object.assign({}, cur);
  if (patch && patch.scene != null && SCENES[patch.scene]) nx.scene = patch.scene;
  if (patch && patch.trackId) {
    const i = TRACKS.findIndex((t) => t.id === patch.trackId && t.kind !== 'local');
    if (i >= 0) { nx.track = i; nx.trackId = patch.trackId; }
  } else if (patch && patch.track != null && TRACKS[patch.track] && TRACKS[patch.track].kind !== 'local') {
    nx.track = Number(patch.track);
    if (TRACKS[patch.track].id) nx.trackId = TRACKS[patch.track].id;
  }
  try { localStorage.setItem('holo_fav', JSON.stringify(nx)); } catch (e) { /* ignore */ }
  return nx;
}
/* 解析「我喜欢的那首」：优先按 id 查（曲库顺序变了也不怕），旧数据回退到索引 */
function favTrackIndex(fav) {
  if (!fav) return -1;
  if (fav.trackId) {
    const i = TRACKS.findIndex((t) => t.id === fav.trackId);
    if (i >= 0) return i;
  }
  if (fav.track != null && TRACKS[fav.track] && TRACKS[fav.track].kind !== 'local') return fav.track;
  return -1;
}

/* ---------------- 提醒 / 备忘（v1.9）：存本机，页面开着时到点播报 ---------------- */
let MEMOS = [];
function loadMemos() {
  try {
    const a = JSON.parse(localStorage.getItem('holo_memos') || '[]');
    MEMOS = Array.isArray(a) ? a.filter((m) => m && typeof m.text === 'string').slice(-40) : [];
  } catch (e) { MEMOS = []; }
}
function saveMemos() {
  try {
    const keep = MEMOS.filter((m) => !m.done || Date.now() - (m.doneAt || 0) < 2 * 86400000).slice(-40);
    localStorage.setItem('holo_memos', JSON.stringify(keep));
  } catch (e) { /* ignore */ }
}
function addMemo(text, at) {
  const item = {
    id: Date.now().toString(36) + Math.floor(Math.random() * 1e4).toString(36),
    text: String(text || '').trim().slice(0, 80) || '这件事',
    at: at ? Number(at) : null, done: false, createdAt: Date.now(),
  };
  MEMOS.push(item);
  saveMemos();
  return item;
}
function clearMemos() {
  MEMOS = MEMOS.filter((m) => m.done);
  saveMemos();
}
function pendingMemos() { return MEMOS.filter((m) => !m.done); }
function fmtMemoTime(at) {
  if (!at) return '备忘';
  const d = new Date(at), n = new Date();
  const hm = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  const day0 = new Date(n.getFullYear(), n.getMonth(), n.getDate()).getTime();
  const dd = Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() - day0) / 86400000);
  if (dd === 0) return '今天 ' + hm;
  if (dd === 1) return '明天 ' + hm;
  return (d.getMonth() + 1) + '月' + d.getDate() + '日 ' + hm;
}
/* 解析中文时间：3 秒后 / 5 分钟后 / 半小时后 / 2 小时后 / 今天 8 点 / 明天 8:30 / 20点15分 */
function parseRemindAt(s) {
  const txt = String(s || '');
  const now = new Date();
  let m = txt.match(/(\d{1,3})\s*(秒钟|秒)(?:钟)?(?:后|之后|以后|内)?/);
  if (m) return { at: now.getTime() + Math.max(1, +m[1]) * 1000, label: m[1] + ' 秒后', rest: txt.replace(m[0], ' ') };
  m = txt.match(/(\d{1,3})\s*(分钟|分)(?:钟)?(?:后|之后|以后|内)?/);
  if (m) return { at: now.getTime() + Math.max(1, +m[1]) * 60000, label: m[1] + ' 分钟后', rest: txt.replace(m[0], ' ') };
  m = txt.match(/半\s*(?:个)?\s*(?:小时|钟头)(?:后|之后|以后)?/);
  if (m) return { at: now.getTime() + 30 * 60000, label: '半小时后', rest: txt.replace(m[0], ' ') };
  m = txt.match(/(\d{1,2})\s*(?:个)?\s*(?:小时|钟头)(?:后|之后|以后)?/);
  if (m) return { at: now.getTime() + Math.max(1, +m[1]) * 3600000, label: m[1] + ' 小时后', rest: txt.replace(m[0], ' ') };
  m = txt.match(/((?:今天|明天|后天|明早|明晚|今早|今晚|明儿)?(?:早上|上午|中午|下午|晚上)?)\s*(\d{1,2})\s*[点:：时]\s*(半|\d{1,2})?\s*分?/);
  if (m) {
    const dayWord = m[1] || '';
    let hh = +m[2];
    const mm = m[3] === '半' ? 30 : (m[3] ? +m[3] : 0);
    if (hh > 24 || mm > 59) return null;
    if (/下午|晚上|今晚|明晚/.test(dayWord) && hh < 12) hh += 12;
    const d = new Date(now.getTime());
    d.setHours(hh, mm, 0, 0);
    if (/后天/.test(dayWord)) d.setDate(d.getDate() + 2);
    else if (/明/.test(dayWord)) d.setDate(d.getDate() + 1);
    if (d.getTime() <= now.getTime() + 800) d.setDate(d.getDate() + 1);
    return { at: d.getTime(), label: fmtMemoTime(d.getTime()), rest: txt.replace(m[0], ' ') };
  }
  return null;
}
/* 到点触发：气泡 + 聊天记录 + 语音播报（不打断正在进行的对话） */
function fireMemo(m) {
  m.done = true; m.doneAt = Date.now();
  saveMemos();
  const say = '到点啦：' + m.text + '。';
  addMsg('ai', '⏰ ' + say, 'happy');
  toast('⏰ ' + say);
  if (state.busy || state.mode === 'bridge' || state.busyPreview) return;
  if (state.state === 'sleeping') setState('idle');
  speak(say, { emotion: 'happy', force: true }).then(() => {
    if (state.busy) return;
    if (state.state === 'speaking') setState(state.sleepPending ? 'sleeping' : 'idle');
    hideBubble(2600);
  });
}
function checkMemos() {
  const now = Date.now();
  for (const m of MEMOS) {
    if (!m.done && m.at && m.at <= now) fireMemo(m);
  }
}

/* ============================================================
   v2.0 歌单：内置 CC 授权曲库（tracks/tracks.json）+ 本机歌曲（File → blob URL）
   - 曲库：21 首 CC0 / CC BY 流行歌（人声流行 / 合成器流行 / 轻快器乐 / 放松器乐）
   - 本机：选择或拖入 mp3 / m4a / wav / ogg / flac，只在本机浏览器里播放，不上传
   ============================================================ */
const LIB_SCENE_BY_TAG = { '人声流行': 'moon', '合成器流行': 'cyber', '轻快器乐': 'sunset', '放松器乐': 'aurora' };
const PL_TAG_ORDER = ['人声流行', '合成器流行', '轻快器乐', '放松器乐'];
const PL_TAG_SYNTH = '原创伴奏';
const PL_TAG_LOCAL = '我的音乐';
const PL_TAG_DISK = '本机曲库';            // v2.1：引擎自动扫描到的本机音乐文件夹 / 音乐软件下载目录
/* tracks.json 的内嵌副本：file:// 直接打开或 fetch 失败时兜底；线上以 tracks/tracks.json 为准 */
const LIB_EMBEDDED = [
  {"id": "spin-drunk", "file": "tracks/spin-drunk.mp3", "title": "Drunk With You", "artist": "Thespinwires", "tag": "人声流行", "vocal": true, "bpm": 155, "dur": 154, "license": "CC BY 3.0", "licenseUrl": "https://creativecommons.org/licenses/by/3.0/", "source": "ccMixter", "sourceUrl": "https://ccmixter.org/files/Thespinwires/45243", "note": "狂欢的朋克流行，副歌很冲"},
  {"id": "spin-used", "file": "tracks/spin-used.mp3", "title": "Used Me", "artist": "Thespinwires", "tag": "人声流行", "vocal": true, "bpm": 140, "dur": 147, "license": "CC BY 3.0", "licenseUrl": "https://creativecommons.org/licenses/by/3.0/", "source": "ccMixter", "sourceUrl": "https://ccmixter.org/files/Thespinwires/45241", "note": "利落的乐队编制流行"},
  {"id": "spin-procrastinating", "file": "tracks/spin-procrastinating.mp3", "title": "Procrastinating in the Sun", "artist": "Thespinwires", "tag": "人声流行", "vocal": true, "bpm": 145, "dur": 185, "license": "CC BY 3.0", "licenseUrl": "https://creativecommons.org/licenses/by/3.0/", "source": "ccMixter", "sourceUrl": "https://ccmixter.org/files/Thespinwires/45240", "note": "阳光午后的拖延症之歌"},
  {"id": "olddog-allthetime", "file": "tracks/olddog-allthetime.mp3", "title": "All the Time (dogmix)", "artist": "oldDog", "tag": "人声流行", "vocal": true, "bpm": 0, "dur": 269, "license": "CC BY 3.0", "licenseUrl": "https://creativecommons.org/licenses/by/3.0/", "source": "ccMixter", "sourceUrl": "https://ccmixter.org/files/oldDog/24618", "note": "女主唱混合流行"},
  {"id": "olddog-rescueme", "file": "tracks/olddog-rescueme.mp3", "title": "Rescue Me", "artist": "oldDog", "tag": "人声流行", "vocal": true, "bpm": 0, "dur": 166, "license": "CC BY 3.0", "licenseUrl": "https://creativecommons.org/licenses/by/3.0/", "source": "ccMixter", "sourceUrl": "https://ccmixter.org/files/oldDog/17747", "note": "女主唱 + 电吉他"},
  {"id": "geert-dirtbag", "file": "tracks/geert-dirtbag.mp3", "title": "Dirtbag", "artist": "geertveneklaas", "tag": "合成器流行", "vocal": true, "bpm": 83, "dur": 240, "license": "CC BY 3.0", "licenseUrl": "https://creativecommons.org/licenses/by/3.0/", "source": "ccMixter", "sourceUrl": "https://ccmixter.org/files/geertveneklaas/20766", "note": "低沉男主唱的合成器流行"},
  {"id": "funny-sunshine", "file": "tracks/funny-sunshine.mp3", "title": "Sunshine (feat. Andres Franco)", "artist": "Funnywico", "tag": "人声流行", "vocal": true, "bpm": 120, "dur": 284, "license": "CC BY 3.0", "licenseUrl": "https://creativecommons.org/licenses/by/3.0/", "source": "ccMixter", "sourceUrl": "https://ccmixter.org/files/Funnywico/45681", "note": "轻快的夏日流行"},
  {"id": "jeff-girlslikeyou", "file": "tracks/jeff-girlslikeyou.mp3", "title": "Girls Like You", "artist": "JeffSpeed68", "tag": "人声流行", "vocal": true, "bpm": 158, "dur": 260, "license": "CC BY 3.0", "licenseUrl": "https://creativecommons.org/licenses/by/3.0/", "source": "ccMixter", "sourceUrl": "https://ccmixter.org/files/JeffSpeed68/44932", "note": "高能流行摇滚"},
  {"id": "wm-fantastic", "file": "tracks/wm-fantastic.mp3", "title": "Fantastic World", "artist": "WinnieTheMoog", "tag": "合成器流行", "vocal": false, "bpm": 0, "dur": 144, "license": "CC BY 4.0", "licenseUrl": "https://creativecommons.org/licenses/by/4.0/", "source": "Wikimedia Commons", "sourceUrl": "https://commons.wikimedia.org/w/index.php?curid=97488520", "note": "WinnieTheMoog 的电子流行"},
  {"id": "mesostic-synthpop", "file": "tracks/mesostic-synthpop.mp3", "title": "Synth Pop (4 on the Floor)", "artist": "Mesostic", "tag": "合成器流行", "vocal": false, "bpm": 0, "dur": 198, "license": "CC0 1.0", "licenseUrl": "https://creativecommons.org/publicdomain/zero/1.0/", "source": "Wikimedia Commons", "sourceUrl": "https://commons.wikimedia.org/w/index.php?curid=61706904", "note": "四踩合成器流行"},
  {"id": "inc-lifeofriley", "file": "tracks/inc-lifeofriley.mp3", "title": "Life of Riley", "artist": "Kevin MacLeod", "tag": "轻快器乐", "vocal": false, "bpm": 102, "dur": 235, "license": "CC BY 4.0", "licenseUrl": "https://creativecommons.org/licenses/by/4.0/", "source": "Incompetech", "sourceUrl": "https://incompetech.com/music/royalty-free/music.html", "note": "轻快明亮的口哨流行"},
  {"id": "inc-somewheresunny", "file": "tracks/inc-somewheresunny.mp3", "title": "Somewhere Sunny (ver 2)", "artist": "Kevin MacLeod", "tag": "轻快器乐", "vocal": false, "bpm": 106, "dur": 115, "license": "CC BY 4.0", "licenseUrl": "https://creativecommons.org/licenses/by/4.0/", "source": "Incompetech", "sourceUrl": "https://incompetech.com/music/royalty-free/music.html", "note": "阳光轻快"},
  {"id": "inc-glitterblast", "file": "tracks/inc-glitterblast.mp3", "title": "Glitter Blast", "artist": "Kevin MacLeod", "tag": "轻快器乐", "vocal": false, "bpm": 100, "dur": 178, "license": "CC BY 4.0", "licenseUrl": "https://creativecommons.org/licenses/by/4.0/", "source": "Incompetech", "sourceUrl": "https://incompetech.com/music/royalty-free/music.html", "note": "尤克里里 + 钟琴的闪亮小调"},
  {"id": "inc-werq", "file": "tracks/inc-werq.mp3", "title": "Werq", "artist": "Kevin MacLeod", "tag": "合成器流行", "vocal": false, "bpm": 125, "dur": 162, "license": "CC BY 4.0", "licenseUrl": "https://creativecommons.org/licenses/by/4.0/", "source": "Incompetech", "sourceUrl": "https://incompetech.com/music/royalty-free/music.html", "note": "合成器流行律动"},
  {"id": "inc-aerosol", "file": "tracks/inc-aerosol.mp3", "title": "Aerosol of my Love", "artist": "Kevin MacLeod", "tag": "轻快器乐", "vocal": false, "bpm": 100, "dur": 142, "license": "CC BY 4.0", "licenseUrl": "https://creativecommons.org/licenses/by/4.0/", "source": "Incompetech", "sourceUrl": "https://incompetech.com/music/royalty-free/music.html", "note": "复古轻松的流行小曲"},
  {"id": "inc-sunshine", "file": "tracks/inc-sunshine.mp3", "title": "Sunshine", "artist": "Kevin MacLeod", "tag": "放松器乐", "vocal": false, "bpm": 88, "dur": 202, "license": "CC BY 4.0", "licenseUrl": "https://creativecommons.org/licenses/by/4.0/", "source": "Incompetech", "sourceUrl": "https://incompetech.com/music/royalty-free/music.html", "note": "钢琴 + 节奏吉他的阳光"},
  {"id": "inc-basicimplosion", "file": "tracks/inc-basicimplosion.mp3", "title": "Basic Implosion", "artist": "Kevin MacLeod", "tag": "轻快器乐", "vocal": false, "bpm": 95, "dur": 190, "license": "CC BY 4.0", "licenseUrl": "https://creativecommons.org/licenses/by/4.0/", "source": "Incompetech", "sourceUrl": "https://incompetech.com/music/royalty-free/music.html", "note": "抓耳的轻快流行"},
  {"id": "inc-gutsbourbon", "file": "tracks/inc-gutsbourbon.mp3", "title": "Guts and Bourbon", "artist": "Kevin MacLeod", "tag": "轻快器乐", "vocal": false, "bpm": 190, "dur": 209, "license": "CC BY 4.0", "licenseUrl": "https://creativecommons.org/licenses/by/4.0/", "source": "Incompetech", "sourceUrl": "https://incompetech.com/music/royalty-free/music.html", "note": "乡村感的欢快流行"},
  {"id": "inc-clearair", "file": "tracks/inc-clearair.mp3", "title": "Clear Air", "artist": "Kevin MacLeod", "tag": "放松器乐", "vocal": false, "bpm": 68, "dur": 184, "license": "CC BY 4.0", "licenseUrl": "https://creativecommons.org/licenses/by/4.0/", "source": "Incompetech", "sourceUrl": "https://incompetech.com/music/royalty-free/music.html", "note": "原声吉他轻松小品"},
  {"id": "syntharia-mimic", "file": "tracks/syntharia-mimic.mp3", "title": "Am I Just a Mimic", "artist": "Syntharia", "tag": "人声流行", "vocal": true, "bpm": 0, "dur": 213, "license": "CC BY 3.0", "licenseUrl": "https://creativecommons.org/licenses/by/3.0/", "source": "Wikimedia Commons", "sourceUrl": "https://commons.wikimedia.org/w/index.php?curid=153471995", "note": "AI 辅助人声流行（Suno 生成，作者以 CC BY 3.0 发布）"},
  {"id": "louie-citypop", "file": "tracks/louie-citypop.mp3", "title": "Ain't Misbehavin' (City Pop)", "artist": "Louie Zong", "tag": "人声流行", "vocal": true, "bpm": 0, "dur": 120, "license": "CC BY 4.0", "licenseUrl": "https://creativecommons.org/licenses/by/4.0/", "source": "Wikimedia Commons", "sourceUrl": "https://commons.wikimedia.org/w/index.php?curid=204906595", "note": "复古城市流行"}
];
let LIB_LOADED = false;
let LIB_FROM_NET = false;
let LOCAL_SEQ = 0;
const plModal = $('#playlistModal');
const plList = $('#plList');
const plChips = $('#plChips');
const plSearch = $('#plSearch');
const plCount = $('#plCount');
const plBtn = $('#plBtn');
const plBtnCount = $('#plBtnCount');
const localFile = $('#localFile');
/* v2.1 本机曲库 / 系统伴唱 相关元素 */
const diskScanBtn = $('#diskScan');
const diskAddBtn = $('#diskAdd');
const diskRootInput = $('#diskRoot');
const plDiskNote = $('#plDiskNote');
const extBtn = $('#extBtn');
const extChip = $('#extChip');
let DISK_SCAN_JOB = null;
let DISK_PROBE_RUN = 0;
const DISK_PROBE_Q = [];
const DISK_INFO = { loaded: false, lastTry: 0, roots: [], drm: 0, truncated: false, scannedAt: 0, err: '' };

function updatePlBtnCount() {
  if (plBtnCount) plBtnCount.textContent = String(TRACKS.length);
}

function trackKindTag(t) {
  if (t.kind === 'synth') return PL_TAG_SYNTH;
  if (t.kind === 'local') return PL_TAG_LOCAL;
  if (t.kind === 'disk') return PL_TAG_DISK;
  return t.tag || '其他';
}

function pushLibTracks(arr) {
  let added = 0;
  for (const it of (Array.isArray(arr) ? arr : [])) {
    if (!it || !it.id || !it.file) continue;
    if (TRACKS.some((t) => t.id === it.id)) continue;
    TRACKS.push({
      kind: 'lib', id: it.id, file: it.file, title: it.title || it.id, artist: it.artist || '',
      tag: it.tag || '其他', vocal: !!it.vocal, bpm: it.bpm || 0, dur: it.dur || 0,
      license: it.license || '', licenseUrl: it.licenseUrl || '', source: it.source || '',
      sourceUrl: it.sourceUrl || '', note: it.note || '', scene: LIB_SCENE_BY_TAG[it.tag] || 'moon',
    });
    added += 1;
  }
  return added;
}

/* 加载内置曲库：优先线上 tracks/tracks.json（方便后续只改 JSON 加歌），失败用内嵌副本 */
function loadLibrary() {
  const finish = (arr, net) => {
    LIB_LOADED = true;
    LIB_FROM_NET = !!net;
    pushLibTracks(arr);
    updatePlBtnCount();
    refreshPlaylistIfOpen();
  };
  if (typeof fetch === 'function' && /^https?:$/.test(location.protocol)) {
    fetch('tracks/tracks.json', { cache: 'no-cache' })
      .then((r) => { if (!r.ok) throw new Error('http ' + r.status); return r.json(); })
      .then((arr) => finish(arr, true))
      .catch(() => finish(LIB_EMBEDDED, false));
  } else {
    finish(LIB_EMBEDDED, false);
  }
}

function plVisibleTracks() {
  const q = String(state.plQuery || '').trim().toLowerCase();
  const f = state.plFilter || '全部';
  const out = [];
  TRACKS.forEach((t, i) => {
    const tag = trackKindTag(t);
    if (f !== '全部' && tag !== f) return;
    if (q) {
      const hay = (t.title + ' ' + (t.artist || '') + ' ' + tag + ' ' + (t.license || '')).toLowerCase();
      if (!hay.includes(q)) return;
    }
    out.push({ t, i });
  });
  return out;
}

/* 唯一刷新入口：分类 chips + 列表 + 计数（事件处理 / 加载完成 / 起播暂停后调用） */
function refreshPlaylist() {
  updatePlBtnCount();
  if (!plModal) return;
  if (plCount) plCount.textContent = String(TRACKS.length);
  const counts = {};
  TRACKS.forEach((t) => { const k = trackKindTag(t); counts[k] = (counts[k] || 0) + 1; });
  const curFilter = state.plFilter || '全部';
  /* 「本机曲库 / 我的音乐」允许为空（扫描不到 / 清空后仍停留并显示引导文案）；其它分类没歌了就回退「全部」 */
  const canBeEmpty = (k) => k === PL_TAG_LOCAL || k === PL_TAG_DISK;
  if (curFilter !== '全部' && !counts[curFilter] && !canBeEmpty(curFilter)) state.plFilter = '全部';
  if (plChips) {
    plChips.innerHTML = '';
    const defs = [['全部', TRACKS.length]];
    PL_TAG_ORDER.forEach((k) => { if (counts[k]) defs.push([k, counts[k]]); });
    [PL_TAG_SYNTH, PL_TAG_DISK, PL_TAG_LOCAL].forEach((k) => {
      if (counts[k] || (k === state.plFilter && canBeEmpty(k)) || (k === PL_TAG_DISK && state.plFilter === PL_TAG_DISK)) defs.push([k, counts[k] || 0]);
    });
    defs.forEach(([name, n]) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'pl-chip' + ((state.plFilter || '全部') === name ? ' on' : '');
      b.dataset.tag = name;
      b.textContent = name + ' ' + n;
      b.addEventListener('click', () => { state.plFilter = name; refreshPlaylist(); });
      plChips.appendChild(b);
    });
  }
  if (!plList) return;
  const rows = plVisibleTracks();
  plList.innerHTML = '';
  if (!rows.length) {
    const empty = document.createElement('div');
    empty.className = 'pl-empty';
    empty.textContent = (state.plFilter === PL_TAG_LOCAL)
      ? '还没有本机歌曲。点上方「从本机选歌」选几首，或者把 mp3 直接拖进页面。'
      : (state.plFilter === PL_TAG_DISK
        ? '还没有扫描到本机歌曲。把歌下载到电脑（音乐软件的下载目录 / 音乐文件夹）后点「扫描本机音乐」；下载目录在别处的话，在下面填文件夹路径加进来。'
        : (state.plQuery ? '没搜到匹配的歌曲，换个关键词试试。' : '这里还没有歌。'));
    plList.appendChild(empty);
    return;
  }
  rows.forEach(({ t, i }) => {
    const onCur = state.musicActive && state.trackIdx === i;
    const row = document.createElement('div');
    row.className = 'pl-item' + (onCur ? ' playing' : '');
    row.setAttribute('role', 'listitem');
    row.dataset.id = t.id || ('idx-' + i);

    const play = document.createElement('button');
    play.type = 'button';
    play.className = 'pl-play';
    play.title = onCur ? (state.musicPaused ? '继续播放' : '暂停') : '播放';
    play.setAttribute('aria-label', (onCur ? (state.musicPaused ? '继续 ' : '暂停 ') : '播放 ') + t.title);
    play.textContent = onCur ? (state.musicPaused ? '▶' : '❚❚') : '▶';
    play.addEventListener('click', () => {
      if (onCur) { if (state.musicPaused) resumeMusic(); else pauseMusic(); refreshPlaylist(); return; }
      startTrack(i);
      closePlaylist();
    });

    const main = document.createElement('button');
    main.type = 'button';
    main.className = 'pl-main';
    const b = document.createElement('b');
    b.textContent = t.title;
    const sub = document.createElement('i');
    sub.textContent = t.kind === 'synth'
      ? (t.tag || '原创 · 伴奏')
      : (t.kind === 'local'
        ? '我的音乐 · 本机文件'
        : (t.kind === 'disk'
          ? ((t.artist || '本机文件') + ' · ' + (t.lib || '本机曲库') + (t.ext ? ' · ' + String(t.ext).toUpperCase() : ''))
          : ((t.artist || '') + ' · ' + (t.tag || '') + (t.license ? ' · ' + t.license : ''))));
    main.appendChild(b);
    main.appendChild(sub);
    main.addEventListener('click', () => {
      if (!onCur) startTrack(i);
      else if (state.musicPaused) resumeMusic();
      closePlaylist();
    });

    const dur = document.createElement('span');
    dur.className = 'pl-dur';
    dur.textContent = t.dur ? fmtTime(t.dur) : (t.kind === 'synth' ? fmtTime(TRACK_DURATION) : '--:--');

    row.appendChild(play);
    row.appendChild(main);
    row.appendChild(dur);

    if (t.kind === 'local') {
      const rm = document.createElement('button');
      rm.type = 'button';
      rm.className = 'pl-rm';
      rm.title = '从歌单移除';
      rm.setAttribute('aria-label', '移除 ' + t.title);
      rm.textContent = '✕';
      rm.addEventListener('click', () => { removeLocalTrack(i); });
      row.appendChild(rm);
    }
    plList.appendChild(row);
  });
}

function refreshPlaylistIfOpen() {
  if (plModal && !plModal.classList.contains('hidden')) refreshPlaylist();
}

function openPlaylist() {
  if (!plModal) return;
  plModal.classList.remove('hidden');
  refreshPlaylist();
  maybeLoadDisk();          // v2.1：打开歌单时自动向本地引擎要「本机曲库」（引擎没起则只显示提示）
}

function closePlaylist() {
  if (plModal) plModal.classList.add('hidden');
}

/* 加入本机歌曲：只创建 blob URL 在本机播放，绝不上传 */
function addLocalFiles(files) {
  const arr = Array.prototype.slice.call(files || []).filter((f) => f && (
    /^audio\//i.test(f.type || '') || /\.(mp3|m4a|wav|ogg|oga|flac|aac|opus|weba)$/i.test(f.name || '')
  ));
  if (!arr.length) { toast('没有找到可播放的音频（支持 mp3 / m4a / wav / ogg / flac）'); return 0; }
  arr.forEach((f) => {
    let title = String(f.name || '未命名').replace(/\.[^.]+$/, '');
    let artist = '本机文件';
    const mm = title.match(/^(.+?)\s+[-–—]\s+(.+)$/);
    if (mm) { artist = mm[1].trim(); title = mm[2].trim(); }
    const t = {
      kind: 'local', id: 'local-' + (++LOCAL_SEQ), file: URL.createObjectURL(f), title: title, artist: artist,
      tag: PL_TAG_LOCAL, vocal: true, bpm: 0, dur: 0, license: '本机文件 · 仅本机播放', licenseUrl: '',
      source: '本机', sourceUrl: '', note: f.name || '', scene: 'moon',
    };
    TRACKS.push(t);
    /* 异步读时长（只读元数据，不上传） */
    try {
      const probe = new Audio();
      probe.preload = 'metadata';
      probe.src = t.file;
      probe.addEventListener('loadedmetadata', () => {
        if (isFinite(probe.duration) && probe.duration > 0) {
          t.dur = Math.round(probe.duration);
          refreshPlaylistIfOpen();
        }
        try { probe.removeAttribute('src'); } catch (e) { /* ignore */ }
      });
      probe.addEventListener('error', () => { try { probe.removeAttribute('src'); } catch (e) { /* ignore */ } });
    } catch (e) { /* ignore */ }
  });
  state.plFilter = PL_TAG_LOCAL;
  updatePlBtnCount();
  refreshPlaylistIfOpen();
  toast('已加入 ' + arr.length + ' 首本机歌曲');
  return arr.length;
}

function removeLocalTrack(i) {
  const t = TRACKS[i];
  if (!t || t.kind !== 'local') return;
  const isCur = state.musicActive && state.trackIdx === i;
  if (isCur) stopMusic();
  try { URL.revokeObjectURL(t.file); } catch (e) { /* ignore */ }
  TRACKS.splice(i, 1);
  if (state.trackIdx > i) state.trackIdx -= 1;
  else if (state.trackIdx >= TRACKS.length) state.trackIdx = Math.max(0, TRACKS.length - 1);
  PLAYER.srcFor = -1;
  updatePlBtnCount();
  refreshPlaylist();
}

/* ---------------- v2.1 本机曲库：本地引擎自动扫描的歌曲（无需手动选文件） ----------------
   数据来自 GET http://127.0.0.1:8766/local/library（扫描 ~/Music 与音乐软件下载目录、以及用户添加的文件夹）
   音频由 GET /local/file?path=... 提供（支持 Range）。只在电脑本机可用；手机 / 线上页面自动降级为提示。 */
function renderDiskNote() {
  if (!plDiskNote) return;
  if (DISK_SCAN_JOB) { plDiskNote.textContent = '正在扫描本机音乐文件夹…'; plDiskNote.classList.remove('err'); return; }
  if (DISK_INFO.err) { plDiskNote.textContent = DISK_INFO.err; plDiskNote.classList.add('err'); return; }
  plDiskNote.classList.remove('err');
  if (!DISK_INFO.loaded) {
    plDiskNote.textContent = '本机曲库：自动扫描音乐软件的下载目录 / 音乐文件夹（需在电脑上运行语音包引擎）';
    return;
  }
  const total = TRACKS.filter((t) => t.kind === 'disk').length;
  const roots = (DISK_INFO.roots || []).map((r) => r && r.path).filter(Boolean);
  const rootTxt = roots.length ? roots.join('；') : '';
  if (!roots.length) {
    plDiskNote.textContent = '本机曲库：没有找到音乐文件夹（可在右上方填路径，把音乐软件的下载目录加进来）';
  } else if (!total) {
    plDiskNote.textContent = '本机曲库：已扫描 ' + rootTxt + '，里面还没有可播放的歌曲（下载的音乐软件若把歌存在别的目录，可在这里填路径添加）';
  } else {
    plDiskNote.textContent = '本机曲库：已扫到 ' + total + ' 首（' + rootTxt + '）'
      + (DISK_INFO.drm ? '；另有 ' + DISK_INFO.drm + ' 首加密格式（ncm / qmc / mgg 等）无法在网页播放' : '')
      + (DISK_INFO.truncated ? '；歌曲较多，只列出最近 ' + total + ' 首' : '');
  }
}

function pumpDiskProbe() {
  while (DISK_PROBE_RUN < 2 && DISK_PROBE_Q.length) {
    const t = DISK_PROBE_Q.shift();
    if (!t || t.dur) continue;
    DISK_PROBE_RUN += 1;
    try {
      const probe = new Audio();
      probe.preload = 'metadata';
      probe.src = t.file;
      const done = () => {
        DISK_PROBE_RUN = Math.max(0, DISK_PROBE_RUN - 1);
        try { probe.removeAttribute('src'); } catch (e) { /* ignore */ }
        setTimeout(pumpDiskProbe, 0);
      };
      probe.addEventListener('loadedmetadata', () => {
        if (isFinite(probe.duration) && probe.duration > 0) { t.dur = Math.round(probe.duration); refreshPlaylistIfOpen(); }
        done();
      }, { once: true });
      probe.addEventListener('error', done, { once: true });
    } catch (e) { DISK_PROBE_RUN = Math.max(0, DISK_PROBE_RUN - 1); }
  }
}
function enqueueDiskProbe(list) {
  (list || []).forEach((t) => { if (t && !t.dur) DISK_PROBE_Q.push(t); });
  pumpDiskProbe();
}

/* 用扫描结果刷新 TRACKS 里的「本机曲库」条目（保留正在播放的曲目对象引用，索引重新对齐） */
function applyDiskLibrary(data) {
  if (!data || data.ok === false) {
    DISK_INFO.err = '本机曲库扫描失败：' + ((data && data.error) || '未知错误');
    renderDiskNote();
    return false;
  }
  const list = Array.isArray(data.tracks) ? data.tracks : [];
  const cur = TRACKS[state.trackIdx] || null;
  const oldByPath = new Map();
  TRACKS.forEach((t) => { if (t.kind === 'disk') oldByPath.set(t.path, t); });
  for (let i = TRACKS.length - 1; i >= 0; i--) if (TRACKS[i].kind === 'disk') TRACKS.splice(i, 1);
  const fresh = [];
  for (const it of list) {
    if (!it || !it.path || !it.url) continue;
    let t = oldByPath.get(it.path);
    if (!t) {
      t = {
        kind: 'disk', id: it.id || ('disk-' + it.path.length + '-' + (it.mtime || 0)), file: VOICE_BASE + it.url, path: it.path,
        title: it.title || it.name || '未命名', artist: it.artist || '', tag: PL_TAG_DISK, lib: it.lib || '本机曲库',
        ext: it.ext || '', size: it.size || 0, mtime: it.mtime || 0, dur: 0, vocal: true, bpm: 0,
        license: '本机文件', licenseUrl: '', source: '本机曲库', sourceUrl: '', note: '', scene: 'moon',
      };
      fresh.push(t);
    } else {
      t.title = it.title || t.title;
      t.artist = it.artist || t.artist;
      t.lib = it.lib || t.lib;
      t.ext = it.ext || t.ext;
      t.mtime = it.mtime || t.mtime;
      t.size = it.size || t.size;
      t.file = VOICE_BASE + it.url;
    }
    TRACKS.push(t);
  }
  DISK_INFO.loaded = true;
  DISK_INFO.roots = data.roots || [];
  DISK_INFO.drm = data.drm || 0;
  DISK_INFO.truncated = !!data.truncated;
  DISK_INFO.scannedAt = data.scannedAt || 0;
  DISK_INFO.lastTry = Date.now();
  DISK_INFO.err = '';
  if (cur) {
    const ni = TRACKS.indexOf(cur);
    if (ni >= 0) state.trackIdx = ni;
    else {
      /* 正在播的磁盘歌曲已经被删掉 / 移出扫描目录 */
      if (state.musicActive) stopMusic();
      state.trackIdx = Math.max(0, Math.min(state.trackIdx, TRACKS.length - 1));
      PLAYER.srcFor = -1;
    }
  }
  if (fresh.length) enqueueDiskProbe(fresh.slice(0, 120));
  updatePlBtnCount();
  renderDiskNote();
  refreshPlaylistIfOpen();
  return true;
}

function loadDiskLibrary(force) {
  if (DISK_SCAN_JOB) return DISK_SCAN_JOB;
  DISK_INFO.lastTry = Date.now();
  DISK_INFO.err = '';
  DISK_SCAN_JOB = (async () => {
    renderDiskNote();
    try {
      const r = await fetch(VOICE_BASE + '/local/library' + (force ? '?refresh=1' : ''), { cache: 'no-store' });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const data = await r.json();
      const ok = applyDiskLibrary(data);
      if (ok && force) {
        const n = TRACKS.filter((t) => t.kind === 'disk').length;
        toast('本机曲库扫描完成：' + n + ' 首' + (data.drm ? '（另有 ' + data.drm + ' 首加密格式无法播放）' : ''));
      }
      return ok;
    } catch (e) {
      DISK_INFO.err = TTS.status === 'online'
        ? '本机曲库扫描失败：' + ((e && e.message) || e)
        : '本机曲库需先在电脑上运行语音包引擎（双击桌面「全息舱-启动语音引擎」），然后重新打开歌单或点「扫描本机音乐」';
      return false;
    } finally {
      DISK_SCAN_JOB = null;
      renderDiskNote();
    }
  })();
  renderDiskNote();
  return DISK_SCAN_JOB;
}

/* 打开歌单时按需扫描（不阻塞 UI；20s 内不重复扫；引擎离线只提示） */
function maybeLoadDisk(force) {
  if (DISK_SCAN_JOB) return;
  if (TTS.status !== 'online') { renderDiskNote(); return; }
  const wait = force ? 0 : (DISK_INFO.loaded ? 60000 : 15000);
  if (Date.now() - DISK_INFO.lastTry < wait) return;
  loadDiskLibrary(!!force);
}

/* 往本机曲库添加一个文件夹（写给本地引擎，保存在 bridge/local_music.json） */
async function addDiskRoot(path) {
  const p = String(path || '').trim();
  if (!p) { toast('先填一个文件夹的完整路径，例如 D:\\Music'); return false; }
  try {
    const r = await fetch(VOICE_BASE + '/local/roots', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ add: p }),
    });
    const data = await r.json();
    if (!r.ok || !data.ok) { toast((data && data.error) || ('添加失败：HTTP ' + r.status)); return false; }
    applyDiskLibrary(data);
    const n = TRACKS.filter((t) => t.kind === 'disk').length;
    toast('已加入文件夹，本机曲库共 ' + n + ' 首');
    return true;
  } catch (e) {
    toast('添加失败：需要电脑上先运行语音包引擎（双击桌面「全息舱-启动语音引擎」）');
    return false;
  }
}

/* ---------------- 工具实现（与 MCP 工具同名） ---------------- */
const TOOL_IMPL = {
  'cabin.set_scene': (a) => { if (SCENES[a.scene]) setScene(a.scene); else throw new Error('unknown scene'); },
  'cabin.set_emotion': (a) => { if (FACE[a.emotion]) setEmotion(a.emotion); else throw new Error('unknown emotion'); },
  'cabin.set_brightness': (a) => setBrightness(a.value),
  'cabin.music.play': (a) => {
    let idx = -1;
    if (typeof a.track === 'number' && TRACKS[a.track]) idx = a.track;
    else if (a.trackId) idx = TRACKS.findIndex((t) => t.id === a.trackId);
    else if (a.query) idx = findTrackByText(String(a.query), true);
    if (idx < 0) idx = state.musicActive ? (state.trackIdx + 1) % TRACKS.length : 0;
    startTrack(idx);
  },
  'cabin.music.pause': () => pauseMusic(),
  'cabin.music.resume': () => resumeMusic(),
  'cabin.music.next': () => nextTrack(),
  'cabin.music.prev': () => prevTrack(),
  'cabin.music.stop': () => stopMusic(),
  'cabin.set_volume': (a) => {
    if (a.voice != null) setVoiceVol(a.voice);
    if (a.music != null) setMusicVol(a.music);
  },
  'cabin.save_fav': (a) => { saveFav(a); },
  'cabin.memo.add': (a) => { addMemo(a.text, a.at); },
  'cabin.memo.clear': () => { clearMemos(); },
  'cabin.set_mode': (a) => {
    if (a.mode === 'sleep') { state.sleepPending = true; stopMusic(); }
    else { state.sleepPending = false; if (state.state === 'sleeping') setState('idle'); }
  },
  'cabin.set_voice': (a) => { if (!VOICES[a.voice]) throw new Error('unknown voice'); applyVoice(a.voice); },
  'cabin.set_avatar': (a) => { if (!applyAvatar(a.avatar)) throw new Error('cannot switch avatar'); },
  'cabin.get_status': () => {},
};

function execTool(name, args, opts) {
  const options = opts || {};
  let ok = true;
  const fn = TOOL_IMPL[name];
  if (!fn) ok = false;
  else {
    try { fn(args || {}); } catch (err) { console.warn('[tool]', name, err); ok = false; }
  }
  if (options.log !== false) addToolLog(name, args, ok);
  if (options.after) options.after(ok);
  return ok;
}

/* ---------------- 语音包引擎（真实神经网络语音） ----------------
   1) 试听：播放预生成的样音 prototype/voices/<id>.mp3（离线可用，真·语音包）
   2) 实时回复：POST bridge /tts {voice, text} → mp3 字节流 → WebAudio 解码播放
   3) 桥接服务未启动时：回退到浏览器 speechSynthesis（如实标注为「系统兜底」）
   播放时用 AnalyserNode 取包络，驱动 3D 形象口型（比纯模拟更跟嘴） */
const VOICE_BASE = 'http://127.0.0.1:8766';
const TTS = {
  status: 'probing',          // probing | online | noedge | offline
  probed: false, probing: null,
  ctx: null, source: null, analyser: null, timeBuf: null, raf: 0,
  playing: false, amp: 0, ampAt: 0, token: 0, audioEl: null, finish: null, sources: [],
  wide: 0,                    // v1.9：说话时的元音宽/圆（频谱重心估计，+ 展唇 / − 圆唇）
  freqBuf: null,              // v1.9：频谱缓冲（判断元音口型）
  out: null,                  // v1.9：人声输出增益（人声音量滑杆）
  lastWarn: 0,
  lastProbeAt: 0,             // 最近一次探测完成的时刻（避免离线时每句回复都多等 1.3s 超时）
  warnedOffline: false,       // 首次探测到离线时提示一次（说明为什么播报与试听不同）
  chain: null, chainCtx: null, // v1.8：试听/播报共用的 WebAudio 人声处理链
};

function getAudioCtx() {
  if (TTS.ctx) return TTS.ctx;
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return null;
  try { TTS.ctx = new AC(); } catch (e) { TTS.ctx = null; }
  return TTS.ctx;
}
function resumeAudioCtx() {
  const c = getAudioCtx();
  if (c && c.state === 'suspended') { try { c.resume().catch(() => {}); } catch (e) { /* ignore */ } }
}
window.addEventListener('pointerdown', resumeAudioCtx, { passive: true });
window.addEventListener('keydown', resumeAudioCtx);

function stopVoicePlayback() {
  TTS.token += 1;
  cancelAnimationFrame(TTS.raf || 0);
  if (TTS.sources && TTS.sources.length) {
    for (const src of TTS.sources) {
      try { src.onended = null; src.stop(); } catch (e) { /* ignore */ }
      try { src.disconnect(); } catch (e) { /* ignore */ }
    }
  }
  TTS.sources = [];
  if (TTS.source) {
    try { TTS.source.onended = null; TTS.source.stop(); } catch (e) { /* ignore */ }
    try { TTS.source.disconnect(); } catch (e) { /* ignore */ }
    TTS.source = null;
  }
  if (TTS.audioEl) {
    try { TTS.audioEl.onended = null; TTS.audioEl.pause(); TTS.audioEl.removeAttribute('src'); TTS.audioEl.load(); } catch (e) { /* ignore */ }
    TTS.audioEl = null;
  }
  TTS.playing = false; TTS.amp = 0; TTS.ampAt = 0; TTS.wide = 0;
  if ('speechSynthesis' in window) { try { window.speechSynthesis.cancel(); } catch (e) { /* ignore */ } }
  const f = TTS.finish;
  TTS.finish = null;
  if (f) f();
}

function startAmpLoop() {
  const tick = () => {
    if (!TTS.playing || !TTS.analyser || !TTS.timeBuf) return;
    TTS.analyser.getByteTimeDomainData(TTS.timeBuf);
    let sum = 0;
    for (let i = 0; i < TTS.timeBuf.length; i++) {
      const x = (TTS.timeBuf[i] - 128) / 128;
      sum += x * x;
    }
    const rms = Math.sqrt(sum / TTS.timeBuf.length);
    TTS.amp = clamp(rms * 3.8, 0, 1);
    TTS.ampAt = performance.now();
    /* v1.9 说话元音口型：前元音（i / e，高频能量强）→ 展唇（+），后元音（u / o，低频能量强）→ 圆唇（−）
       用「高频带 vs 低频带」能量比估计。实测频谱重心在 1.6k~2.2kHz 几乎不动（一直顶在上限），
       改成 750Hz 以下与 1.1kHz 以上的能量占比之差，才能真的分出「咿」和「哦」 */
    if (TTS.freqBuf && TTS.analyser) {
      TTS.analyser.getByteFrequencyData(TTS.freqBuf);
      const buf = TTS.freqBuf, an = TTS.analyser;
      const binHz = an.context.sampleRate / an.fftSize;
      let lo = 0, hi = 0;
      for (let i = 1; i < buf.length; i++) {
        const hz = i * binHz;
        if (hz > 4000) break;
        const p = buf[i] * buf[i];
        if (hz < 750) lo += p; else if (hz > 1100) hi += p;
      }
      const tot = lo + hi;
      if (tot > 36000) {
        const r = (hi - lo) / tot;                       // 实测前元音约 +0.4~+0.8，后元音约 -0.3~-0.1
        const tgt = clamp((r - 0.26) / 0.38, -1, 1);
        TTS.wide += (tgt - TTS.wide) * 0.32;
      } else {
        TTS.wide *= 0.86;
      }
    }
    TTS.raf = requestAnimationFrame(tick);
  };
  cancelAnimationFrame(TTS.raf || 0);
  TTS.raf = requestAnimationFrame(tick);
}

/* ---------- 试听 / 播报共用的「舱内人声」处理链（v1.8） ----------
   样音试听与实时播报都从这条链走，保证两边音色、响度、空间感完全一致：
     source → 低切(70Hz) → 低架暖化(+2.2dB@190Hz) → 高架提亮(+1.6dB@4.2kHz)
            → 干声 0.94 + 轻混响 0.10（0.75s 衰减噪声脉冲，模拟小舱内空间）
            → 轻压缩（thr -20dB / ratio 2.6 / 6ms attack）→ Analyser（口型包络）→ 输出
   作用：抹掉 TTS 干声的「耳机直灌 / 电子味」，把音量托稳，听感更接近舱里真人在说话。 */
function buildVoiceChain(ctx) {
  const input = ctx.createGain();
  input.gain.value = 1.0;
  let tail = input;
  try {
    const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 70; hp.Q.value = 0.7;
    const low = ctx.createBiquadFilter(); low.type = 'lowshelf'; low.frequency.value = 190; low.gain.value = 2.2;
    const high = ctx.createBiquadFilter(); high.type = 'highshelf'; high.frequency.value = 4200; high.gain.value = 1.6;
    input.connect(hp); hp.connect(low); low.connect(high);
    const dry = ctx.createGain(); dry.gain.value = 0.94;
    const wet = ctx.createGain(); wet.gain.value = 0.10;
    const conv = ctx.createConvolver();
    const len = Math.max(256, Math.floor(ctx.sampleRate * 0.75));
    const ir = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const d = ir.getChannelData(ch);
      for (let i = 0; i < len; i++) {
        const tt = i / ctx.sampleRate;
        /* 12ms 预延迟 + 指数衰减噪声：听感是「小房间轻混响」，不是教堂 */
        d[i] = tt < 0.012 ? 0 : ((Math.random() * 2 - 1) * Math.exp(-tt * 5.2) * 0.6);
      }
    }
    conv.buffer = ir;
    const mix = ctx.createGain(); mix.gain.value = 1.0;
    high.connect(dry); dry.connect(mix);
    high.connect(conv); conv.connect(wet); wet.connect(mix);
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -20; comp.knee.value = 20; comp.ratio.value = 2.6;
    comp.attack.value = 0.006; comp.release.value = 0.22;
    mix.connect(comp);
    tail = comp;
  } catch (e) { tail = input; /* 极旧浏览器：直通，不影响功能 */ }
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 512;
  analyser.smoothingTimeConstant = 0.5;
  tail.connect(analyser);
  /* v1.9：人声输出增益（人声音量滑杆）；Analyser 放在它前面，口型包络不受音量影响 */
  const out = ctx.createGain();
  out.gain.value = voiceGainValue();
  analyser.connect(out);
  out.connect(ctx.destination);
  return { input: input, analyser: analyser, out: out };
}
function voiceChain(ctx) {
  if (!TTS.chain || TTS.chainCtx !== ctx) {
    TTS.chain = buildVoiceChain(ctx);
    TTS.chainCtx = ctx;
    TTS.out = TTS.chain.out;
  }
  return TTS.chain;
}

/* WebAudio 解码播放：返回 Promise，播放结束 / 被打断时 resolve。
   支持多段（长回复按句切开的 2 段）顺序排程，段与段之间留 gapMs 毫秒的「气口」 */
function playAudioBuffers(buffers, gapMs) {
  const ctx = getAudioCtx();
  if (!ctx) return Promise.reject(new Error('no AudioContext'));
  resumeAudioCtx();
  return Promise.all(buffers.map((b) => ctx.decodeAudioData(b.slice(0)))).then((decoded) => new Promise((resolve) => {
    const token = ++TTS.token;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      if (TTS.token === token) {
        TTS.playing = false; TTS.amp = 0; TTS.ampAt = 0;
        cancelAnimationFrame(TTS.raf || 0);
      }
      if (TTS.finish === finish) TTS.finish = null;
      resolve(true);
    };
    TTS.finish = finish;
    const chain = voiceChain(ctx);
    TTS.analyser = chain.analyser;
    TTS.timeBuf = new Uint8Array(chain.analyser.fftSize);
    TTS.freqBuf = new Uint8Array(chain.analyser.frequencyBinCount);
    TTS.wide = 0;
    const srcs = [];
    let at = ctx.currentTime + 0.03;
    decoded.forEach((buffer, i) => {
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.connect(chain.input);
      src.start(at);
      at += buffer.duration + (i < decoded.length - 1 ? (gapMs || 0) / 1000 : 0);
      srcs.push(src);
    });
    TTS.sources = srcs;
    TTS.source = srcs[0];
    TTS.playing = true;
    srcs[srcs.length - 1].onended = finish;
    startAmpLoop();
  }));
}
function playAudioBuffer(arrayBuffer, tag) {
  return playAudioBuffers([arrayBuffer], 0);
}

/* HTMLAudio 兜底（file:// 下 fetch 被拦截时播放本地样音） */
function playAudioElement(url, tag) {
  return new Promise((resolve) => {
    const token = ++TTS.token;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      if (TTS.token === token) { TTS.playing = false; TTS.ampAt = 0; }
      if (TTS.finish === finish) TTS.finish = null;
      resolve(true);
    };
    TTS.finish = finish;
    const a = new Audio();
    a.preload = 'auto';
    a.src = url;
    try { a.volume = clamp(state.voiceVol / 100, 0, 1); } catch (e) { /* ignore */ }
    TTS.audioEl = a;
    TTS.playing = true;
    a.onended = finish;
    a.onerror = finish;
    try {
      const p = a.play();
      if (p && p.catch) p.catch(() => finish());
    } catch (e) { finish(); }
  });
}

function packOf(id) {
  const v = VOICES[id] || VOICES.xiaozhi;
  return Object.assign({ id: v.id || id, file: v.file, engine: v.engine }, v);
}

/* 分句策略（v1.8）：整句优先。
   - 日常回复（去标点后 ≤ 48 字）→ 整句一次 /tts：和试听样音走完全相同的合成方式，
     一句话的语调、连读、停顿都由神经网络一次生成，没有多段拼接的「一句一顿」机械感。
   - 只有长文本（> 48 字，如换语音包的说明）才按句切成最多 2 段并行合成，段间留自然气口。 */
function splitSpeech(text) {
  const t = String(text || '').trim();
  if (!t) return [];
  const bare = t.replace(/[。！？!?～~，,、；;：:…\s]/g, '');
  if (bare.length <= 48) return [t];
  const raw = t.match(/[^。！？!?～~]+[。！？!?～~]*/g) || [t];
  const parts = [];
  for (const seg of raw) {
    const s = String(seg || '').trim();
    if (!s) continue;
    /* 过短的尾句（如「好。」）并回上一句，别把话切碎 */
    if (parts.length && s.replace(/[。！？!?～~，,、…]/g, '').length <= 2) parts[parts.length - 1] += s;
    else parts.push(s);
  }
  if (parts.length > 2) parts.splice(1, parts.length - 1, parts.slice(1).join(''));
  return parts.length ? parts : [t];
}

/* 单句实时合成：voice + text + emotion → mp3 字节。emotion 决定语气（服务端 prosody() 折算） */
async function fetchTts(text, pack, emotion) {
  const res = await fetch(VOICE_BASE + '/tts', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ voice: pack.id, text: String(text || ''), emotion: emotion || 'neutral' }),
  });
  if (!res.ok) throw new Error('tts ' + res.status);
  const buf = await res.arrayBuffer();
  if (buf.byteLength < 700) throw new Error('empty tts');
  return buf;
}

/* 播放语音包：sample=true 用预生成样音；否则请求 /tts 实时合成（带情绪语气 + 分句气口）。成功返回 true */
async function playVoicePack(pack, o) {
  const opts = o || {};
  if (opts.sample) {
    const url = 'voices/' + pack.file;
    try {
      const res = await fetch(url, { cache: 'force-cache' });
      if (!res.ok) throw new Error('status ' + res.status);
      const buf = await res.arrayBuffer();
      if (buf.byteLength < 600) throw new Error('empty sample');
      await playAudioBuffer(buf, 'sample');
      return true;
    } catch (e) {
      try {
        await playAudioElement(url, 'sample');
        return true;
      } catch (e2) { /* 无样音 */ }
    }
    return false;
  }
  if (TTS.status !== 'online') return false;
  const emotion = opts.emotion || state.emotion || 'neutral';
  const token0 = TTS.token;
  try {
    const parts = splitSpeech(opts.text);
    if (!parts.length) return false;
    const bufs = await Promise.all(parts.map((p) => fetchTts(p, pack, emotion)));
    /* 等合成期间被停掉 / 切了语音包 / 来了新回复：这一条作废，别再冒出来抢话 */
    if (TTS.token !== token0) return false;
    const gap = (EMO_PROSODY[emotion] || EMO_PROSODY.neutral).gap;
    await playAudioBuffers(bufs, gap);
    return true;
  } catch (e) {
    const now = performance.now();
    if (now - TTS.lastWarn > 6000) {
      TTS.lastWarn = now;
      markTtsOffline('实时语音包合成失败，先回退到系统语音');
    }
    return false;
  }
}

/* ---------- 语音包引擎探测与状态 ---------- */
function renderVoiceStatus() {
  if (!voiceEngineEl || !voiceStatusRow) return;
  const v = VOICES[state.voice] || VOICES.xiaozhi;
  const short = String(v.engine || '').split('-').pop().replace('Neural', '');
  voiceStatusRow.classList.remove('online', 'sample', 'busy');
  if (TTS.status === 'probing') {
    voiceStatusRow.classList.add('busy');
    voiceEngineEl.textContent = '正在检测语音包引擎…';
  } else if (TTS.status === 'online') {
    voiceStatusRow.classList.add('online');
    voiceEngineEl.textContent = '语音包引擎在线 · ' + short + ' 实时合成';
    voiceStatusRow.title = 'Edge Neural 实时合成已就绪：回复与试听都由真实神经网络语音包播放，回复按情绪调整语速 / 音调 / 音量并分句留气口' + (v.note ? ' · ' + v.note : '');
  } else if (TTS.status === 'noedge') {
    voiceStatusRow.classList.add('sample');
    voiceEngineEl.textContent = '引擎在线但缺 edge-tts（仅能听样音）';
    voiceStatusRow.title = '在终端执行 pip install edge-tts 后重启 bridge/server.py 即可实时合成';
  } else {
    voiceStatusRow.classList.add('sample');
    voiceEngineEl.textContent = '引擎未启动 · 回复走系统语音（音色与试听不同）';
    voiceStatusRow.title = '语音包引擎（bridge/server.py）没在运行：试听仍播放预生成的神经语音样音，对话回复只能退化为浏览器系统语音，所以听起来和试听不一样。在项目目录运行 python bridge/server.py 启动引擎，页面几秒内会自动连上（无需刷新），之后回复与试听就是同一个声线。';
  }
}

function markTtsOffline(msg) {
  TTS.status = 'offline';
  renderVoiceStatus();
  if (msg) toast(msg);
}

async function probeTts(silent) {
  if (TTS.probing) return TTS.probing;
  TTS.probing = (async () => {
    let status = 'offline';
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 1300);
      const res = await fetch(VOICE_BASE + '/health', { cache: 'no-store', signal: ctrl.signal });
      clearTimeout(timer);
      if (res.ok) {
        const j = await res.json();
        status = j && j.tts ? 'online' : 'noedge';
      }
    } catch (e) { status = 'offline'; }
    TTS.probed = true;
    TTS.probing = null;
    TTS.lastProbeAt = performance.now();
    const prev = TTS.status;
    TTS.status = status;
    renderVoiceStatus();
    if (!silent && status === 'online' && prev !== 'online') toast('语音包引擎已连接：真实神经网络语音已就绪');
    if (status === 'online' && prev !== 'online' && plModal && !plModal.classList.contains('hidden')) maybeLoadDisk(true);
    if (status !== 'online' && prev === 'online') renderDiskNote();
    /* 首次发现引擎没起：告诉用户「播报为什么和试听不一样」+ 怎么恢复（每次打开页面只提醒一次） */
    if (status !== 'online' && !TTS.warnedOffline) {
      TTS.warnedOffline = true;
      toast(status === 'noedge'
        ? '引擎在线但缺 edge-tts：pip install edge-tts 后重启 bridge/server.py'
        : '未检测到语音包引擎：回复暂用系统语音（音色与试听不同）。运行 python bridge/server.py 后几秒自动连上');
    }
    return status;
  })();
  return TTS.probing;
}

/* ---------- 系统语音兜底（非语音包，仅当引擎不可用时） ---------- */
let sysVoices = [];
function refreshSysVoices() {
  try { sysVoices = window.speechSynthesis ? (window.speechSynthesis.getVoices() || []) : []; }
  catch (e) { sysVoices = []; }
}
if ('speechSynthesis' in window) {
  refreshSysVoices();
  try { window.speechSynthesis.onvoiceschanged = refreshSysVoices; } catch (e) { /* ignore */ }
}

function pickSystemVoice(v) {
  const zh = sysVoices.filter((x) => /^zh|cmn|Chinese|中文|普通话/i.test(String(x.lang) + ' ' + String(x.name)));
  const pool = zh.length ? zh : sysVoices;
  for (const re of (v.prefer || [])) {
    const hit = pool.find((x) => re.test(String(x.name) + ' ' + String(x.voiceURI)));
    if (hit) return hit;
  }
  return zh[0] || null;
}

function speakSystem(text, v, emotion) {
  return new Promise((resolve) => {
    if (!('speechSynthesis' in window)) {
      setTimeout(resolve, Math.min(1800, 400 + text.length * 40));
      return;
    }
    let done = false;
    const finish = () => { if (done) return; done = true; resolve(); };
    const timer = setTimeout(finish, Math.max(2500, Math.min(11000, 800 + text.length * 260)));
    try {
      window.speechSynthesis.cancel();
      const emo = EMO_PROSODY[emotion] || EMO_PROSODY.neutral;
      const dyn = (VOICE_TONE[v.id] || TONE_DEFAULT).dyn || 1;
      const u = new SpeechSynthesisUtterance(text);
      u.lang = v.lang || 'zh-CN';
      /* 系统语音兜底也按情绪改语速 / 音调，不至于一把平调到底 */
      u.rate = clamp((v.fpRate || 1) * (1 + emo.rate * dyn / 100), 0.5, 1.8);
      u.pitch = clamp((v.fpPitch || 1) + emo.pitch * dyn * 0.02, 0.4, 2);
      const sv = pickSystemVoice(v);
      if (sv) { u.voice = sv; if (sv.lang) u.lang = sv.lang; }
      u.volume = clamp(state.voiceVol / 100, 0, 1);
      u.onboundary = () => { pulseSpeech(); };
      u.onend = () => { clearTimeout(timer); finish(); };
      u.onerror = () => { clearTimeout(timer); finish(); };
      window.speechSynthesis.speak(u);
    } catch (e) {
      clearTimeout(timer);
      setTimeout(finish, 1500);
    }
  });
}

/* ---------- 播报：语音包优先，失败才回退系统语音 ---------- */
function speak(text, opts) {
  const options = opts || {};
  const v = VOICES[state.voice] || VOICES.xiaozhi;
  const pack = packOf(state.voice);
  setState('speaking');
  showBubble(text, AVATARS[state.avatar] ? AVATARS[state.avatar].short : '小智');
  stopVoicePlayback();
  return new Promise((resolve) => {
    let done = false;
    let guard = null;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(guard);
      resolve();
    };
    const est = Math.max(1200, Math.min(10000, 700 + text.length * 200));
    guard = setTimeout(finish, est + 5000);
    (async () => {
      if (!ttsChk.checked && !options.force) { setTimeout(finish, Math.min(est, 1800)); return; }
      if (options.sample) {
        const ok = await playVoicePack(pack, { sample: true });
        if (ok) { finish(); return; }
      } else {
        /* 修 v1.6 竞态：原来探测中（probing）直接跳过 /tts 掉进系统语音。
           现在：探测中 / 刚探测过失败（>4s）先 await 探测结果再决定；在线就整句合成。 */
        if (TTS.status !== 'online') {
          const fresh = TTS.lastProbeAt && (performance.now() - TTS.lastProbeAt < 4000);
          if (TTS.status === 'probing' || !fresh) await probeTts(true);
        }
        if (TTS.status === 'online') {
          const ok = await playVoicePack(pack, { sample: false, text: text, emotion: options.emotion || state.emotion });
          if (ok) { finish(); return; }
        }
      }
      await speakSystem(text, v, options.emotion || state.emotion);
      finish();
    })().catch(() => finish());
  });
}

/* ---------- 语音包切换 / 试听 ---------- */
function applyVoice(id, silent) {
  if (!VOICES[id]) return false;
  if (state.busyPreview) {
    state.busyPreview = false;
    stopVoicePlayback();
    if (!state.busy) { setState(state.sleepPending ? 'sleeping' : 'idle'); hideBubble(0); }
  }
  const changed = state.voice !== id;
  /* 切包立即生效：当前若还在播旧语音包的回复，停掉它，避免「新包 + 旧声」错位 */
  if (changed && TTS.playing) stopVoicePlayback();
  state.voice = id;
  const v = VOICES[id];
  voiceSel.value = id;
  try { localStorage.setItem('holo_voice', id); } catch (e) { /* ignore */ }
  voiceSel.title = '语音包：' + v.name + ' · 神经网络语音 ' + v.engine + '（' + v.rate + ' / ' + v.pitch + '）' + (v.note ? ' · ' + v.note : '');
  renderVoiceStatus();
  if (!silent) toast('语音包 → ' + v.emoji + ' ' + v.name + '（' + String(v.engine).split('-').pop().replace('Neural', '') + '）');
  return true;
}

function previewVoice() {
  if (state.busy) { toast('小智正在回应，稍等一下～'); return; }
  if (state.busyPreview) { stopVoicePlayback(); state.busyPreview = false; setState(state.sleepPending ? 'sleeping' : 'idle'); hideBubble(0); return; }
  const v = VOICES[state.voice] || VOICES.xiaozhi;
  const wasSleeping = state.state === 'sleeping';
  state.busyPreview = true;
  speak(v.sample, { preview: true, force: true, sample: true }).then(() => {
    state.busyPreview = false;
    if (!state.busy) {
      setState(wasSleeping || state.sleepPending ? 'sleeping' : 'idle');
      hideBubble(1200);
    }
  });
}

/* 桥接模式下服务端推来 tts 句子时，也用它来播真实语音包 */
function bridgeSpeakText(text, emotion) {
  if (!ttsChk.checked || !text) return;
  const pack = packOf(state.voice);
  const emo = emotion || state.emotion || 'neutral';
  stopVoicePlayback();
  /* 用当前语音包实时合成（带情绪语气）；失败或非在线时用同一语音包的语速 / 音调 / 语言走系统语音兜底。
     探测中 / 刚探测失败（>4s）先等探测结果，别抢在探测返回前就掉进系统语音（v1.8 修竞态）。 */
  const go = (online) => {
    if (online) {
      playVoicePack(pack, { sample: false, text: text, emotion: emo })
        .then((ok) => { if (!ok) speakSystem(text, pack, emo); })
        .catch(() => { speakSystem(text, pack, emo); });
    } else {
      speakSystem(text, pack, emo);
    }
  };
  if (TTS.status === 'online') { go(true); return; }
  const fresh = TTS.lastProbeAt && (performance.now() - TTS.lastProbeAt < 4000);
  if (TTS.status === 'probing' || !fresh) {
    probeTts(true).then((st) => go(st === 'online')).catch(() => go(false));
  } else {
    go(false);
  }
}

/* ---------------- 规则大脑（本地演示） ---------------- */
const FALLBACKS = [
  '嗯嗯，我在听。你还可以让我「放首歌」「换个场景」或者「调暗一点」。',
  '这个我还在学。不过点歌、切场景、讲笑话这些，我都很拿手。',
  '好呀，我记下了。要不要顺便听一首《玻璃海》？',
  '听起来不错。想看看全息舱换个颜色吗？可以说「换成赛博场景」。',
];
/* ---------------- 方言回复本地化（回复文本也跟语音包同步） ----------------
   选了方言语音包后：① 播报声线用该语音包；② 回复「说什么」也换成该方言的说法——
   气泡 / 聊天字幕里显示的文字 = 播报出去的文字，避免「粤语声线读普通话台词」的割裂感。
   仅对本地演示 / 桥接演示大脑的固定回复做改写；普通话语音包原样返回；
   规则带 ^...$ 全句锚定且幂等，换包回复自带的方言 sample 直接短路原样返回。 */
const DIALECT_LOCALE = (() => {
  /* —— 川渝话（川哥 / 幺妹 共用；与 Edge 川普韵律匹配） —— */
  const chuan = {
    rules: [
      [/^我在呢，已经醒啦。$/, '在嘞在嘞，我已经醒了哈。'],
      [/^记住啦，(.*?)。以后我就这么叫你。$/, '记到起了，$1。以后我就这么喊你。'],
      [/^你是(.*?)呀，我当然记得。$/, '你是$1嗦，我啷个会搞忘嘛。'],
      [/^你还没告诉我你的名字呢，说一句「我叫某某」我就记住啦。$/, '你还没跟我说你叫啥子嘛，说一句「我叫某某」我就记到了。'],
      [/^现在场景是「(.*?)」，亮度 (\d+)%，(.*?)。音色是(.*?)，形象是(.*?)。$/, '这会儿场景是「$1」，亮度 $2%，$3。声音是$4，样子是$5。'],
      [/^好呀，我变成「(.*?)」啦。$/, '要得，我变成「$1」了哈。'],
      [/^你好呀(.*?)，我是小智，现在住在全息舱里。想听歌、换场景，还是聊聊天？$/, '你好嘛$1，我是小智，就住在这个全息舱里头。想听歌、换个场景，还是摆哈龙门阵？'],
      [/^现在是 (\d+) 点 (\d+) 分。$/, '这会儿是 $1 点 $2 分。'],
      [/^今天是 (\d+) 月 (\d+) 日，星期(.)。$/, '今天是 $1 月 $2 号，星期$3。'],
      [/^我偷偷看了一眼窗外：晴，23 度，湿度 48%。不过这是演示天气，接上真实天气接口才会实时更新。很适合把音量调小一点，听首歌。$/, '我悄悄瞅了一眼窗子外头：晴，23 度，湿度 48%。不过这是演示天气，接到真实天气接口才得实时更新。巴适得很，把音量调小点，听首歌嘛。'],
      [/^好，下一首。$/, '要得，下一首哈。'],
      [/^现在还没在放歌，先来一首《(.*?)》吧。$/, '这会儿还没得歌在放，先来一首《$1》嘛。'],
      [/^好，先暂停。想继续的时候说「继续」就行。$/, '要得，先按起。想听就喊一声「继续」。'],
      [/^现在没有暂停的歌，要不要说「放首歌」？$/, '没得按起的歌，要不要说声「放首歌」？'],
      [/^现在没有在放歌哦。说「放首歌」，我给你挑一首。$/, '这会儿没得歌在放哦。说声「放首歌」，我给你挑一首巴适的。'],
      [/^现在没有在放歌哦。$/, '这会儿没得歌在放哦。'],
      [/^继续播放。$/, '接到放，走起。'],
      [/^好的，音乐关掉了。$/, '要得，音乐关了哈。'],
      [/^现在放的是《(.*?)》——(.*?)。$/, '这会儿放的是《$1》——$2。'],
      [/^好呀，为你播放《(.*?)》，灯光切到「(.*?)」。$/, '要得，给你放《$1》，灯光调到「$2」。'],
      [/^场景切到「(.*?)」了，看看舱里的光。$/, '场景给你切到「$1」了，看一哈舱里的光嘛。'],
      [/^亮度调到 (\d+)% 了，这样看得更清楚。$/, '亮度调到 $1% 了，看起清楚得多。'],
      [/^亮度调到 (\d+)% 了，温柔一点。$/, '亮度调到 $1% 了，柔和点，不刺眼。'],
      [/^亮度调到 (\d+)% 了。$/, '亮度调到 $1% 了哈。'],
      [/^好，我先休息了。需要我的时候，叫一声小智就行。$/, '要得，我先眯一哈。要找我，喊一声小智就成。'],
      [/^嘿嘿，看见你我也很开心。$/, '嘿嘿，看到你我硬是开心得很。'],
      [/^怎么啦？我陪你待一会儿。$/, '啷个了嘛？我陪你待一会儿。'],
      [/^哇，真的吗？$/, '哇，硬是真的嗦？'],
      [/^嗯……让我想想。$/, '嗯……等我好生想一哈。'],
      [/^嗯嗯，我在听。你还可以让我「放首歌」「换个场景」或者「调暗一点」。$/, '嗯嗯，我在听到的。你还可以喊我「放首歌」「换个场景」，或者「调暗一点」。'],
      [/^这个我还在学。不过点歌、切场景、讲笑话这些，我都很拿手。$/, '这个我还在学。不过点歌、换场景、讲笑话这些，我拿手得很。'],
      [/^好呀，我记下了。要不要顺便听一首《玻璃海》？$/, '要得，我记到了。要不要顺便听一首《玻璃海》？'],
      [/^听起来不错。想看看全息舱换个颜色吗？可以说「换成赛博场景」。$/, '听到起还巴适。想不想看全息舱换个颜色？说声「换成赛博场景」就行。'],
    ],
    words: [
      [/为什么/g, '为啥子'],
      [/什么/g, '啥子'],
      [/怎么/g, '啷个'],
      [/一下/g, '一哈'],
      [/现在/g, '这会儿'],
      [/可以/g, '要得'],
      [/没有/g, '没得'],
    ],
  };

  /* —— 东北话 —— */
  const dongbei = {
    rules: [
      [/^我在呢，已经醒啦。$/, '在呢在呢，早就醒啦。'],
      [/^记住啦，(.*?)。以后我就这么叫你。$/, '记牢了，$1。往后我就这么喊你。'],
      [/^你是(.*?)呀，我当然记得。$/, '你是$1呀，我能不记得嘛。'],
      [/^你还没告诉我你的名字呢，说一句「我叫某某」我就记住啦。$/, '你还没告诉我你叫啥呢，说一句「我叫某某」我就能记牢。'],
      [/^现在场景是「(.*?)」，亮度 (\d+)%，(.*?)。音色是(.*?)，形象是(.*?)。$/, '这会儿场景是「$1」，亮度 $2%，$3。声儿是$4，模样是$5。'],
      [/^好呀，我变成「(.*?)」啦。$/, '成，我这就变成「$1」。'],
      [/^你好呀(.*?)，我是小智，现在住在全息舱里。想听歌、换场景，还是聊聊天？$/, '你好啊$1，我是小智，就住这全息舱里。想听歌、换场景，还是唠两句？'],
      [/^现在是 (\d+) 点 (\d+) 分。$/, '这会儿 $1 点 $2 分。'],
      [/^今天是 (\d+) 月 (\d+) 日，星期(.)。$/, '今儿是 $1 月 $2 号，星期$3。'],
      [/^我偷偷看了一眼窗外：晴，23 度，湿度 48%。不过这是演示天气，接上真实天气接口才会实时更新。很适合把音量调小一点，听首歌。$/, '我偷摸瞅了一眼窗外：晴，23 度，湿度 48%。不过这是演示天气，接上真实天气接口才能实时更新。这天气不赖，把音量调小点，听首歌呗。'],
      [/^好，下一首。$/, '成，下一首，走着！'],
      [/^现在还没在放歌，先来一首《(.*?)》吧。$/, '还没放歌呢，先整一首《$1》呗。'],
      [/^好，先暂停。想继续的时候说「继续」就行。$/, '成，先停一下。想接着听就喊「继续」。'],
      [/^现在没有暂停的歌，要不要说「放首歌」？$/, '没停着的歌，要不喊一声「放首歌」？'],
      [/^现在没有在放歌哦。说「放首歌」，我给你挑一首。$/, '这会儿没放歌呢。喊声「放首歌」，我给你挑一个。'],
      [/^现在没有在放歌哦。$/, '这会儿没放歌呢。'],
      [/^继续播放。$/, '接着放，走起。'],
      [/^好的，音乐关掉了。$/, '成，音乐关了。'],
      [/^现在放的是《(.*?)》——(.*?)。$/, '这会儿放的是《$1》——$2。'],
      [/^好呀，为你播放《(.*?)》，灯光切到「(.*?)」。$/, '成，给你放《$1》，灯光切到「$2」。'],
      [/^场景切到「(.*?)」了，看看舱里的光。$/, '场景给你整成「$1」了，瞅瞅舱里的光。'],
      [/^亮度调到 (\d+)% 了，这样看得更清楚。$/, '亮度调到 $1% 了，这下瞅得清楚了。'],
      [/^亮度调到 (\d+)% 了，温柔一点。$/, '亮度调到 $1% 了，柔点儿。'],
      [/^亮度调到 (\d+)% 了。$/, '亮度调到 $1% 了。'],
      [/^好，我先休息了。需要我的时候，叫一声小智就行。$/, '成，我先眯着了。要用我的时候，喊一嗓子小智就成。'],
      [/^嘿嘿，看见你我也很开心。$/, '嘿嘿，瞅见你我也老开心了。'],
      [/^怎么啦？我陪你待一会儿。$/, '咋的了？我陪你待一会儿。'],
      [/^哇，真的吗？$/, '嚯，真的假的？'],
      [/^嗯……让我想想。$/, '嗯……我寻思寻思。'],
      [/^嗯嗯，我在听。你还可以让我「放首歌」「换个场景」或者「调暗一点」。$/, '嗯嗯，我听着呢。你还能让我「放首歌」「换个场景」，或者「调暗一点」。'],
      [/^这个我还在学。不过点歌、切场景、讲笑话这些，我都很拿手。$/, '这个我还在学。不过点歌、换场景、讲笑话这些，我都挺拿手。'],
      [/^好呀，我记下了。要不要顺便听一首《玻璃海》？$/, '成，我记下了。要不顺便听一首《玻璃海》？'],
      [/^听起来不错。想看看全息舱换个颜色吗？可以说「换成赛博场景」。$/, '听着不赖。想不想瞅瞅全息舱换个颜色？说声「换成赛博场景」就行。'],
    ],
    words: [
      [/为什么/g, '为啥'],
      [/什么/g, '啥'],
      [/怎么/g, '咋'],
      [/现在/g, '这会儿'],
      [/一下/g, '一下子'],
    ],
  };

  /* —— 陕西话 —— */
  const shaanxi = {
    rules: [
      [/^我在呢，已经醒啦。$/, '在呢，早醒咧。'],
      [/^记住啦，(.*?)。以后我就这么叫你。$/, '记住咧，$1。往后就这么叫你。'],
      [/^你是(.*?)呀，我当然记得。$/, '你是$1嘛，我咋能忘咧。'],
      [/^你还没告诉我你的名字呢，说一句「我叫某某」我就记住啦。$/, '你还没给我说你叫啥呢，说一句「我叫某某」我就记住咧。'],
      [/^现在场景是「(.*?)」，亮度 (\d+)%，(.*?)。音色是(.*?)，形象是(.*?)。$/, '这会儿场景是「$1」，亮度 $2%，$3。声儿是$4，模样是$5。'],
      [/^好呀，我变成「(.*?)」啦。$/, '能成，我变成「$1」咧。'],
      [/^你好呀(.*?)，我是小智，现在住在全息舱里。想听歌、换场景，还是聊聊天？$/, '你好呀$1，我是小智，就住在这全息舱里。想听歌、换场景，还是谝一会儿？'],
      [/^现在是 (\d+) 点 (\d+) 分。$/, '这会儿 $1 点 $2 分咧。'],
      [/^今天是 (\d+) 月 (\d+) 日，星期(.)。$/, '今儿是 $1 月 $2 号，星期$3。'],
      [/^我偷偷看了一眼窗外：晴，23 度，湿度 48%。不过这是演示天气，接上真实天气接口才会实时更新。很适合把音量调小一点，听首歌。$/, '我偷着瞅了一眼窗外：晴，23 度，湿度 48%。不过这是演示天气，接上真实天气接口才会实时更新。美得很，把音量调小些，听首歌。'],
      [/^好，下一首。$/, '能成，下一首。'],
      [/^现在还没在放歌，先来一首《(.*?)》吧。$/, '还没放歌呢，先来一首《$1》嘛。'],
      [/^好，先暂停。想继续的时候说「继续」就行。$/, '能成，先停一哈。想听咧就喊「继续」。'],
      [/^现在没有暂停的歌，要不要说「放首歌」？$/, '没停着的歌，要不要说声「放首歌」？'],
      [/^现在没有在放歌哦。说「放首歌」，我给你挑一首。$/, '这会儿没放歌呢。说声「放首歌」，我给你挑一个。'],
      [/^现在没有在放歌哦。$/, '这会儿没放歌呢。'],
      [/^继续播放。$/, '接着放。'],
      [/^好的，音乐关掉了。$/, '成咧，音乐关咧。'],
      [/^现在放的是《(.*?)》——(.*?)。$/, '这会儿放的是《$1》——$2。'],
      [/^好呀，为你播放《(.*?)》，灯光切到「(.*?)」。$/, '能成，给你放《$1》，灯光切到「$2」。'],
      [/^场景切到「(.*?)」了，看看舱里的光。$/, '场景切到「$1」咧，看看舱里的光。'],
      [/^亮度调到 (\d+)% 了，这样看得更清楚。$/, '亮度调到 $1% 咧，这下看得清楚。'],
      [/^亮度调到 (\d+)% 了，温柔一点。$/, '亮度调到 $1% 咧，柔和些。'],
      [/^亮度调到 (\d+)% 了。$/, '亮度调到 $1% 咧。'],
      [/^好，我先休息了。需要我的时候，叫一声小智就行。$/, '能成，我先歇下咧。要用我的时候，叫一声小智就行。'],
      [/^嘿嘿，看见你我也很开心。$/, '嘿嘿，看着你我也美得很。'],
      [/^怎么啦？我陪你待一会儿。$/, '咋咧？我陪你待一会儿。'],
      [/^哇，真的吗？$/, '呀，真个的？'],
      [/^嗯……让我想想。$/, '嗯……叫我思量思量。'],
      [/^嗯嗯，我在听。你还可以让我「放首歌」「换个场景」或者「调暗一点」。$/, '嗯嗯，听着呢。你还能叫我「放首歌」「换个场景」，或者「调暗一点」。'],
      [/^这个我还在学。不过点歌、切场景、讲笑话这些，我都很拿手。$/, '这个我还在学。不过点歌、换场景、讲笑话这些，我都拿手。'],
      [/^好呀，我记下了。要不要顺便听一首《玻璃海》？$/, '能成，我记下咧。要不要顺便听一首《玻璃海》？'],
      [/^听起来不错。想看看全息舱换个颜色吗？可以说「换成赛博场景」。$/, '听着美得很。想不想看看全息舱换个颜色？说声「换成赛博场景」就行。'],
    ],
    words: [
      [/为什么/g, '为啥'],
      [/什么/g, '啥'],
      [/怎么/g, '咋'],
      [/现在/g, '这会儿'],
      [/没有/g, '没'],
      [/一下/g, '一哈'],
      [/好的/g, '能成'],
    ],
  };

  /* —— 粤语（晓曼 / 云龙 共用，繁体书面粤语） —— */
  const yue = {
    rules: [
      [/^我在呢，已经醒啦。$/, '喺度呀，我已經醒咗喇。'],
      [/^记住啦，(.*?)。以后我就这么叫你。$/, '記住咗喇，$1。之後我就咁叫你。'],
      [/^你是(.*?)呀，我当然记得。$/, '你係$1呀，我梗係記得啦。'],
      [/^你还没告诉我你的名字呢，说一句「我叫某某」我就记住啦。$/, '你仲未話我知你叫咩名呀，講句「我叫某某」我就記住㗎喇。'],
      [/^现在场景是「(.*?)」，亮度 (\d+)%，(.*?)。音色是(.*?)，形象是(.*?)。$/, '而家場景係「$1」，亮度 $2%，$3。把聲係$4，形象係$5。'],
      [/^好呀，我变成「(.*?)」啦。$/, '好呀，我變咗做「$1」喇。'],
      [/^你好呀(.*?)，我是小智，现在住在全息舱里。想听歌、换场景，还是聊聊天？$/, '你好呀$1，我係小智，而家住喺全息艙入面。想聽歌、轉場景，定係傾下偈？'],
      [/^现在是 (\d+) 点 (\d+) 分。$/, '而家係 $1 點 $2 分。'],
      [/^今天是 (\d+) 月 (\d+) 日，星期(.)。$/, '今日係 $1 月 $2 號，星期$3。'],
      [/^我偷偷看了一眼窗外：晴，23 度，湿度 48%。不过这是演示天气，接上真实天气接口才会实时更新。很适合把音量调小一点，听首歌。$/, '我偷偷望咗一眼窗外：晴，23 度，濕度 48%。不過呢個係演示天氣，接上真實天氣接口先會實時更新。好適合將音量校細啲，聽首歌。'],
      [/^好，下一首。$/, '好呀，下一首。'],
      [/^现在还没在放歌，先来一首《(.*?)》吧。$/, '而家仲未播歌，不如先嚟一首《$1》啦。'],
      [/^好，先暂停。想继续的时候说「继续」就行。$/, '好，暫停先。想繼續嘅時候講「繼續」就得。'],
      [/^现在没有暂停的歌，要不要说「放首歌」？$/, '冇暫停緊嘅歌，要唔要講「放首歌」？'],
      [/^现在没有在放歌哦。说「放首歌」，我给你挑一首。$/, '而家冇播緊歌喎。講「放首歌」，我幫你揀一首。'],
      [/^现在没有在放歌哦。$/, '而家冇播緊歌喎。'],
      [/^继续播放。$/, '繼續播放。'],
      [/^好的，音乐关掉了。$/, '好，音樂熄咗喇。'],
      [/^现在放的是《(.*?)》——(.*?)。$/, '而家播緊嘅係《$1》——$2。'],
      [/^好呀，为你播放《(.*?)》，灯光切到「(.*?)」。$/, '好呀，幫你播《$1》，燈光轉去「$2」。'],
      [/^场景切到「(.*?)」了，看看舱里的光。$/, '場景轉咗去「$1」喇，睇下艙入面嘅光。'],
      [/^亮度调到 (\d+)% 了，这样看得更清楚。$/, '亮度校到 $1% 喇，咁樣睇得清楚啲。'],
      [/^亮度调到 (\d+)% 了，温柔一点。$/, '亮度校到 $1% 喇，柔和啲。'],
      [/^亮度调到 (\d+)% 了。$/, '亮度校到 $1% 喇。'],
      [/^好，我先休息了。需要我的时候，叫一声小智就行。$/, '好，我休息先喇。要搵我嘅時候，叫聲小智就得。'],
      [/^嘿嘿，看见你我也很开心。$/, '嘿嘿，見到你我好開心呀。'],
      [/^怎么啦？我陪你待一会儿。$/, '點呀？我陪你坐陣。'],
      [/^哇，真的吗？$/, '哇，真係㗎？'],
      [/^嗯……让我想想。$/, '嗯……畀我諗諗。'],
      [/^嗯嗯，我在听。你还可以让我「放首歌」「换个场景」或者「调暗一点」。$/, '嗯嗯，我聽緊。你都仲可以叫我「放首歌」「轉個場景」，或者「校暗啲」。'],
      [/^这个我还在学。不过点歌、切场景、讲笑话这些，我都很拿手。$/, '呢個我仲學緊。不過點歌、轉場景、講笑話呢啲，我都幾拿手㗎。'],
      [/^好呀，我记下了。要不要顺便听一首《玻璃海》？$/, '好呀，我記低咗。要唔要順便聽一首《玻璃海》？'],
      [/^听起来不错。想看看全息舱换个颜色吗？可以说「换成赛博场景」。$/, '聽落唔錯。想唔想睇下全息艙轉個顏色？可以講「換成賽博場景」。'],
    ],
    words: [
      [/为什么/g, '點解'],
      [/什么/g, '咩'],
      [/怎么/g, '點樣'],
      [/现在/g, '而家'],
      [/没有/g, '冇'],
      [/一下/g, '一陣'],
      [/好的/g, '好'],
      [/谢谢/g, '多謝'],
    ],
  };

  /* —— 台湾腔（晓臻 / 云哲 共用，繁体 + 台湾口语） —— */
  const taiwan = {
    rules: [
      [/^我在呢，已经醒啦。$/, '我在這邊呀，已經醒囉。'],
      [/^记住啦，(.*?)。以后我就这么叫你。$/, '記住囉，$1。以後我就這樣叫你。'],
      [/^你是(.*?)呀，我当然记得。$/, '你是$1呀，我當然記得喔。'],
      [/^你还没告诉我你的名字呢，说一句「我叫某某」我就记住啦。$/, '你還沒告訴我你的名字耶，說一句「我叫某某」我就記住囉。'],
      [/^现在场景是「(.*?)」，亮度 (\d+)%，(.*?)。音色是(.*?)，形象是(.*?)。$/, '現在場景是「$1」，亮度 $2%，$3。聲音是$4，形象是$5。'],
      [/^好呀，我变成「(.*?)」啦。$/, '好喔，我變成「$1」了。'],
      [/^你好呀(.*?)，我是小智，现在住在全息舱里。想听歌、换场景，还是聊聊天？$/, '嗨$1，我是小智，現在住在全息艙裡。想聽歌、換場景，還是聊聊天呢？'],
      [/^现在是 (\d+) 点 (\d+) 分。$/, '現在是 $1 點 $2 分。'],
      [/^今天是 (\d+) 月 (\d+) 日，星期(.)。$/, '今天是 $1 月 $2 日，星期$3。'],
      [/^我偷偷看了一眼窗外：晴，23 度，湿度 48%。不过这是演示天气，接上真实天气接口才会实时更新。很适合把音量调小一点，听首歌。$/, '我偷偷看了一下窗外：晴，23 度，濕度 48%。不過這是演示天氣，接上真實天氣接口才會即時更新。很適合把音量調小一點，聽首歌。'],
      [/^好，下一首。$/, '好喔，下一首～'],
      [/^现在还没在放歌，先来一首《(.*?)》吧。$/, '現在還沒在放歌，先來一首《$1》吧。'],
      [/^好，先暂停。想继续的时候说「继续」就行。$/, '好喔，先暫停。想繼續的時候說「繼續」就可以囉。'],
      [/^现在没有暂停的歌，要不要说「放首歌」？$/, '沒有暫停的歌耶，要不要說「放首歌」？'],
      [/^现在没有在放歌哦。说「放首歌」，我给你挑一首。$/, '現在沒有在放歌喔。說「放首歌」，我幫你挑一首。'],
      [/^现在没有在放歌哦。$/, '現在沒有在放歌喔。'],
      [/^继续播放。$/, '繼續播放。'],
      [/^好的，音乐关掉了。$/, '好喔，音樂關掉了。'],
      [/^现在放的是《(.*?)》——(.*?)。$/, '現在放的是《$1》——$2。'],
      [/^好呀，为你播放《(.*?)》，灯光切到「(.*?)」。$/, '好喔，為你播放《$1》，燈光切到「$2」。'],
      [/^场景切到「(.*?)」了，看看舱里的光。$/, '場景切到「$1」了，看看艙裡的光。'],
      [/^亮度调到 (\d+)% 了，这样看得更清楚。$/, '亮度調到 $1% 了，這樣看得更清楚。'],
      [/^亮度调到 (\d+)% 了，温柔一点。$/, '亮度調到 $1% 了，溫柔一點。'],
      [/^亮度调到 (\d+)% 了。$/, '亮度調到 $1% 了。'],
      [/^好，我先休息了。需要我的时候，叫一声小智就行。$/, '好，我先休息了。需要我的時候，叫一聲小智就行。'],
      [/^嘿嘿，看见你我也很开心。$/, '嘿嘿，看到你我也很開心。'],
      [/^怎么啦？我陪你待一会儿。$/, '怎麼啦？我陪你待一會兒。'],
      [/^哇，真的吗？$/, '哇，真的嗎？'],
      [/^嗯……让我想想。$/, '嗯……讓我想想。'],
      [/^嗯嗯，我在听。你还可以让我「放首歌」「换个场景」或者「调暗一点」。$/, '嗯嗯，我在聽。你還可以叫我「放首歌」「換個場景」，或者「調暗一點」。'],
      [/^这个我还在学。不过点歌、切场景、讲笑话这些，我都很拿手。$/, '這個我還在學。不過點歌、換場景、講笑話這些，我都很拿手。'],
      [/^好呀，我记下了。要不要顺便听一首《玻璃海》？$/, '好喔，我記下了。要不要順便聽一首《玻璃海》？'],
      [/^听起来不错。想看看全息舱换个颜色吗？可以说「换成赛博场景」。$/, '聽起來不錯。想看看全息艙換個顏色嗎？可以說「換成賽博場景」。'],
    ],
    words: [
      [/为什么/g, '為什麼'],
      [/什么/g, '什麼'],
      [/怎么/g, '怎麼'],
      [/现在/g, '現在'],
      [/没有/g, '沒有'],
      [/看见/g, '看到'],
    ],
  };

  return {
    chuange: chuan, yaomei: chuan,
    xiaobei: dongbei, xiaoni: shaanxi,
    xiaoman: yue, wanlung: yue,
    xiaozhen: taiwan, yunjhe: taiwan,
  };
})();

/* 把回复文本按当前方言语音包本地化；普通话包 / 已是方言原文（sample）则原样返回 */
function localizeReply(text, vid) {
  const t = String(text == null ? '' : text);
  const v = VOICES[vid || state.voice];
  if (!t || !v || v.group !== 'dialect') return t;
  if (t === v.sample) return t;
  const L = DIALECT_LOCALE[v.id];
  if (!L) return t;
  let out = t;
  for (const pair of (L.rules || [])) out = out.replace(pair[0], pair[1]);
  for (const pair of (L.words || [])) out = out.replace(pair[0], pair[1]);
  return out;
}

/* ---------------- 文本口吻层（v1.6）：给回复补上语气词与句尾口气 ----------------
   在 localizeReply 之后执行：气泡 / 聊天记录里显示的文字 = 播报出去的文字。
   - 只动「。」结尾的陈述句：开心 / 惊讶 → 该语音包的性格收尾（！或～）；思考 / 难过 → ……；
     平静时柔和系语音包（end 为 ～）的短句用 ～ 收尾。
   - 普通话包短陈述句（≤22 字、不含引号书名号）按口癖补一个轻语气词（呀 / 啦 / 哦）。
   - 样音 sample、问句（？）、已有 ！/～/… 的句子原样保留。 */
const _HABIT_BLOCK = /[吧呢啊吗呀啦哦嘛咯呗哈了着过～…！？]$/;
function flavorReply(text, vid, emotion) {
  const t = String(text == null ? '' : text);
  const v = VOICES[vid || state.voice];
  if (!t || !v || t === v.sample) return t;
  const tone = VOICE_TONE[v.id] || TONE_DEFAULT;
  const emo = emotion || 'neutral';
  let out = t;
  if (/。$/.test(out) && tone.habit && out.length <= 22 && !/[「」《》]/.test(out) && (emo === 'happy' || emo === 'neutral')) {
    const body = out.slice(0, -1);
    if (body && !_HABIT_BLOCK.test(body)) out = body + tone.habit + '。';
  }
  if (/。$/.test(out)) {
    const body = out.slice(0, -1);
    if (emo === 'happy' || emo === 'surprised') out = body + (tone.end && tone.end !== '。' ? tone.end : '！');
    else if (emo === 'thinking' || emo === 'sad') out = body + '……';
    else if (emo === 'neutral' && tone.end === '～' && out.length <= 16 && !/[「」《》]/.test(out)) out = body + '～';
  }
  return out;
}

let fallbackIdx = 0;

function pickScene(text) {
  const map = [
    [/极光/, 'aurora'],
    [/月夜|月亮|月光|月/, 'moon'],
    [/樱|粉/, 'sakura'],
    [/赛博|霓虹|紫/, 'cyber'],
    [/余晖|夕阳|落日|暖|金/, 'sunset'],
  ];
  for (const [re, id] of map) if (re.test(text)) return id;
  return null;
}

function mockThink(raw, wasSleeping) {
  const text = String(raw || '').trim();
  const noSpace = text.replace(/\s+/g, '');
  const out = (say, emotion, tools) => ({ say, emotion: emotion || 'neutral', tools: tools || [] });

  /* 从休眠中被叫醒 */
  if (wasSleeping && /醒|开机|起床|在吗|你好|小智/.test(noSpace) && !/放|歌|场景|亮|暗|几点|笑话|待机|暂停|继续|下一首|停/.test(noSpace)) {
    return out('我在呢，已经醒啦。', 'happy');
  }

  /* 记忆：我叫 XX */
  let m = noSpace.match(/(?:我叫|叫我|记住我叫|叫我)([\u4e00-\u9fa5A-Za-z0-9_]{1,10})/);
  if (m && !/什么|谁/.test(noSpace)) {
    const name = m[1].replace(/[，。！？,.!?].*$/, '');
    state.userName = name;
    try { localStorage.setItem('holo_user_name', name); } catch (e) { /* ignore */ }
    return out('记住啦，' + name + '。以后我就这么叫你。', 'happy');
  }
  if (/我是谁|我叫什么|还记得我|知道我是谁/.test(noSpace)) {
    return out(state.userName ? '你是' + state.userName + '呀，我当然记得。' : '你还没告诉我你的名字呢，说一句「我叫某某」我就记住啦。', state.userName ? 'happy' : 'neutral');
  }

  /* 状态查询 */
  if (/状态|现在.*(场景|亮度|播放|放)|情况怎么样/.test(noSpace)) {
    const song = state.musicActive ? '《' + TRACKS[state.trackIdx].title + '》' + (state.musicPaused ? '（已暂停）' : '（播放中）') : '没有在放歌';
    const v = VOICES[state.voice] || VOICES.xiaozhi;
    return out('现在场景是「' + SCENES[state.scene].name + '」，亮度 ' + state.brightness + '%，' + song
      + '。音色是' + v.name + '，形象是' + AVATARS[state.avatar].name + '。', 'neutral');
  }

  /* 音量 / 伴奏（v1.9）：人声、伴奏分开调；放在换语音包之前，避免「声音大一点」被当成换声线 */
  if (/音量|大声|小声|响一点|轻一点|大点声|小点声|小声点|大声点|人声|声音.{0,3}(大|小|响|轻|高|低|调)|伴奏|音乐.*(大|响|小|轻)|(大|响|小|轻)一点.*(音乐|伴奏)/.test(noSpace)) {
    const pct = noSpace.match(/(?:音量|人声|伴奏|音乐)(?:调到|调成|设为|设成|到)?(\d{1,3})%?/);
    const isMusic = /伴奏|音乐/.test(noSpace) && !/人声|说话|播报|声音/.test(noSpace);
    const isVoice = /人声|说话|播报|声音/.test(noSpace) && !/伴奏|音乐/.test(noSpace);
    if (pct && /音量/.test(noSpace) && !isMusic && !isVoice) {
      const v = clamp(Number(pct[1]), 0, 100);
      const mv = clamp(Math.round(v * 0.5), 0, 100);
      return out('音量调到 ' + v + '%：人声 ' + v + '、伴奏 ' + mv + '。', 'neutral', [{ tool: 'cabin.set_volume', args: { voice: v, music: mv } }]);
    }
    if (pct && (isMusic || isVoice)) {
      const v = clamp(Number(pct[1]), 0, 100);
      if (isMusic) return out('伴奏音量调到 ' + v + '% 了。', 'neutral', [{ tool: 'cabin.set_volume', args: { music: v } }]);
      return out('人声音量调到 ' + v + '% 了。', 'neutral', [{ tool: 'cabin.set_volume', args: { voice: v } }]);
    }
    const up = /大|响|高|加/.test(noSpace) && !/小|轻|低|减|关/.test(noSpace);
    const down = /小|轻|低|减|关/.test(noSpace) && !/大|响|高|加/.test(noSpace);
    if (up || down) {
      const d = up ? 15 : -15;
      if (isMusic) {
        const mv = clamp(state.musicVol + d, 0, 100);
        return out('伴奏音量调到 ' + mv + '% 了。', 'neutral', [{ tool: 'cabin.set_volume', args: { music: mv } }]);
      }
      if (isVoice) {
        const vv = clamp(state.voiceVol + d, 0, 100);
        return out('人声音量调到 ' + vv + '% 了。', 'neutral', [{ tool: 'cabin.set_volume', args: { voice: vv } }]);
      }
      const vv = clamp(state.voiceVol + d, 0, 100), mv = clamp(state.musicVol + Math.round(d / 2), 0, 100);
      return out('好，' + (up ? '大声一点' : '小声一点') + '：人声 ' + vv + '%，伴奏 ' + mv + '%。', 'happy', [{ tool: 'cabin.set_volume', args: { voice: vv, music: mv } }]);
    }
    return out('音量可以用右侧的「人声 / 伴奏」滑杆调，也可以跟我说「大声点」「伴奏小一点」。', 'neutral');
  }

  /* 提醒 / 备忘（v1.9）：先看清单 / 清空，再建新的 */
  if (/我的提醒|提醒清单|有哪些提醒|有什么提醒|哪些提醒|记了什么|记下了什么|看看提醒|待办清单|备忘录/.test(noSpace) && !/提醒我|记一下|记下来|设个提醒/.test(noSpace)) {
    const list = pendingMemos();
    if (!list.length) return out('现在没有要提醒的事。想记的话说「提醒我 1 分钟后 喝水」。', 'neutral');
    const parts = list.slice(0, 5).map((m, i) => (i + 1) + '）' + (m.at ? fmtMemoTime(m.at) + ' ' : '') + m.text);
    return out('你有 ' + list.length + ' 条提醒：' + parts.join('；') + '。', 'neutral');
  }
  if (/(清空|取消|删掉|删除|去掉).*(提醒|备忘)|(提醒|备忘).*(都清|清空|全删|都不要)/.test(noSpace)) {
    if (!pendingMemos().length) return out('现在没有提醒可以清。', 'neutral');
    return out('好，提醒都清空了。', 'neutral', [{ tool: 'cabin.memo.clear', args: {} }]);
  }
  if (/提醒我|提醒一下|记一下|记下来|帮我记|备忘一下|记个事|设个提醒|定个提醒|设个闹钟|定个闹钟/.test(noSpace)) {
    const mm = text.match(/([^，。！？,.!?]*(?:提醒我|提醒一下|记一下|记下来|帮我记[一下]?|备忘一下|记个事|设个提醒|定个提醒|设个闹钟|定个闹钟))[：:，,\s]*(.*)$/);
    const prefix = mm ? mm[1] : '';
    const restIn = mm ? (mm[2] || '') : text;
    const tm = parseRemindAt(prefix + ' ' + restIn);
    const rawTask = tm ? tm.rest : (prefix + ' ' + restIn);
    const task = rawTask
      .replace(/提醒我|提醒一下|记一下|记下来|帮我记一下|帮我记|备忘一下|记个事|设个提醒|定个提醒|设个闹钟|定个闹钟/g, '')
      .replace(/^[，,：:\s]+|[，,。！!？?\s～~]+$/g, '').trim() || '这件事';
    if (tm) {
      return out('好嘞，' + tm.label + (/\d$/.test(tm.label) ? ' ' : '') + '提醒你：' + task + '。到点我会开口叫你。', 'happy', [{ tool: 'cabin.memo.add', args: { text: task, at: tm.at } }]);
    }
    return out('记下了：' + task + '。', 'neutral', [{ tool: 'cabin.memo.add', args: { text: task } }]);
  }

  /* 上一首 / 再来一遍（v1.9） */
  if (/上一首|上一曲|前一首|前面那首|倒回去|往回切/.test(noSpace)) {
    const idx = state.musicActive ? (state.trackIdx - 1 + TRACKS.length) % TRACKS.length : TRACKS.length - 1;
    return out('好，上一首：《' + TRACKS[idx].title + '》。', 'happy', [{ tool: 'cabin.music.prev', args: {} }]);
  }
  if (/再来一遍|再放一遍|重放|重新放|重唱|再唱一遍|再来一次|再听一遍/.test(noSpace)) {
    if (!state.musicActive) {
      return out('好呀，来一首《' + TRACKS[0].title + '》。', 'happy', [
        { tool: 'cabin.set_scene', args: { scene: TRACKS[0].scene } },
        { tool: 'cabin.music.play', args: { track: 0 } },
      ]);
    }
    return out('好，再来一遍《' + TRACKS[state.trackIdx].title + '》。', 'happy', [{ tool: 'cabin.music.play', args: { track: state.trackIdx } }]);
  }

  /* 记住喜好 / 老样子（v1.9；v2.0 起支持曲库任意歌名，按曲目 id 记，刷新不丢） */
  if (/喜欢|爱听|最爱|偏爱|爱看/.test(noSpace)) {
    const favScene = pickScene(noSpace);
    let favTrack = findTrackByText(noSpace, false);
    if (favTrack < 0) {
      if (/玻璃海|玻璃/.test(noSpace)) favTrack = 0;
      else if (/星屑|电车/.test(noSpace)) favTrack = 1;
      else if (/凌晨|四点/.test(noSpace)) favTrack = 2;
    }
    if (favScene != null || favTrack >= 0) {
      const both = [];
      if (favScene != null) both.push('「' + SCENES[favScene].name + '」场景');
      if (favTrack >= 0) both.push('《' + TRACKS[favTrack].title + '》');
      const args = {};
      if (favScene != null) args.scene = favScene;
      if (favTrack >= 0) {
        args.track = favTrack;
        if (TRACKS[favTrack].id) args.trackId = TRACKS[favTrack].id;
      }
      return out('记住啦，你喜欢' + both.join('和') + '。以后说「老样子」，我就照这个来。', 'happy', [{ tool: 'cabin.save_fav', args: args }]);
    }
    if (!/声音|音色|语音|形象|角色|样子|说话|方言|小[暖澈糯夜燃智艺]|晓[北妮曼]|云[龙哲]|川哥|幺妹/.test(noSpace)) {
      return out('你想让我记下最喜欢哪个场景、哪首歌？可以说「我喜欢月夜的场景」或者「我喜欢《玻璃海》」「我喜欢 Drunk With You」。', 'happy');
    }
  }
  if (/老样子|照旧|按我喜欢的|和我口味|老规矩/.test(noSpace)) {
    const fav = loadFav();
    const favIdx = favTrackIndex(fav);
    if (fav.scene == null && favIdx < 0) return out('你还没告诉我喜欢什么呢。说一句「我喜欢月夜的场景」，我就记住啦。', 'neutral');
    const tools = [];
    const names = [];
    if (fav.scene != null && SCENES[fav.scene]) { tools.push({ tool: 'cabin.set_scene', args: { scene: fav.scene } }); names.push('「' + SCENES[fav.scene].name + '」场景'); }
    if (favIdx >= 0) {
      const ft = TRACKS[favIdx];
      tools.push({ tool: 'cabin.music.play', args: ft.id ? { track: favIdx, trackId: ft.id } : { track: favIdx } });
      names.push('《' + ft.title + '》');
    }
    return out('好，老样子：' + names.join(' + ') + '。', 'happy', tools);
  }

  /* 换语音包：普通话 7 款 + 方言 8 款（含川渝话 2 款） */
  if (/音色|声音|语音包|发音人|嗓音|声线|换个声|换女声|换男声|女声|男声|童声|御姐|萝莉|大叔|方言|东北话|东北腔|陕西话|陕西腔|关中话|粤语|广东话|白话|香港话|台湾腔|台湾话|台普|湾湾|小艺|晓北|晓妮|晓曼|云龙|晓臻|云哲|川渝|川普|椒盐|川哥|幺妹|四川话|河南话|湖南话|上海话|天津话|山东话|闽南话|潮汕话|客家话|武汉话|重庆话|贵州话|云南话|广西话|江西话|(换|切|改|用|要|来)(成|到)?小[暖澈糯夜燃智艺]/.test(noSpace)) {
    let vid = null;
    const direct = [['小暖', 'nuan'], ['小澈', 'che'], ['小糯', 'nuo'], ['小夜', 'ye'], ['小燃', 'ran'], ['小艺', 'xiaoyi'], ['小智', 'xiaozhi'],
      ['晓北', 'xiaobei'], ['晓妮', 'xiaoni'], ['晓曼', 'xiaoman'], ['云龙', 'wanlung'], ['晓臻', 'xiaozhen'], ['云哲', 'yunjhe'], ['川哥', 'chuange'], ['幺妹', 'yaomei']];
    for (const pair of direct) {
      if (noSpace.includes(pair[0]) && (/换|用|要|听|改|来|切/.test(noSpace) || noSpace.includes('的声音') || noSpace.length <= 5)) vid = pair[1];
    }
    /* 方言地区 → 对应方言语音包 */
    if (!vid) {
      if (/东北|辽宁|xiaobei/i.test(noSpace)) vid = 'xiaobei';
      else if (/陕西|关中|xiaoni/i.test(noSpace)) vid = 'xiaoni';
      else if (/川渝|四川|重庆|成都|川普|椒盐|川哥|幺妹/.test(noSpace)) vid = (/幺妹|女声|女|yaomei/i.test(noSpace) ? 'yaomei' : 'chuange');
      else if (/粤语|广东话|白话|香港话|粤式/.test(noSpace)) vid = (/男声|男|云龙|wanlung/i.test(noSpace) ? 'wanlung' : 'xiaoman');
      else if (/台湾腔|台湾话|台普|湾湾/.test(noSpace)) vid = (/男声|男|云哲|yunjhe/i.test(noSpace) ? 'yunjhe' : 'xiaozhen');
      else if (/云龙|wanlung/i.test(noSpace)) vid = 'wanlung';
      else if (/云哲|yunjhe/i.test(noSpace)) vid = 'yunjhe';
    }
    if (!vid) {
      if (/河南|湖南|上海|天津|山东|闽南|潮汕|客家|武汉|贵州|云南|广西|江西|浙江|苏州/.test(noSpace)) {
        return out('这个方言我这儿暂时还没内置。我现在有 8 款方言语音包：东北话晓北、陕西话晓妮、川渝话川哥和幺妹、粤语晓曼和云龙、台湾腔晓臻和云哲。想要河南话、湖南话这些，得给语音包引擎接上阿里云百炼 / 火山引擎 / 腾讯云 / 乡音阁的音色源（或本地模型），步骤写在 docs/04 的 1.5 节。', 'happy');
      }
      if (/方言/.test(noSpace)) {
        return out('我会 8 款方言语音包：东北话晓北、陕西话晓妮、川渝话川哥（男）和幺妹（女）、粤语晓曼（女）和云龙（男）、台湾腔晓臻（女）和云哲（男）。你可以说「用东北话跟我唠两句」「换粤语」「用川渝话跟我说两句」，也可以点右侧试听。', 'happy');
      }
      if (/活泼|少女|清亮|甜/.test(noSpace)) vid = 'xiaoyi';
      else if (/女|姐姐|温柔|知性|暖/.test(noSpace)) vid = 'nuan';
      else if (/童|萝莉|软|萌|可爱|小朋友|宝宝/.test(noSpace)) vid = 'nuo';
      else if (/深夜|电台|夜/.test(noSpace)) vid = 'ye';
      else if (/低沉|磁性|大叔|成熟|男/.test(noSpace)) vid = 'che';
      else if (/燃|热血|高能|激动|活力/.test(noSpace)) vid = 'ran';
      else if (/少年|清爽|默认|原版/.test(noSpace)) vid = 'xiaozhi';
    }
    if (!vid) {
      return out('我有 15 个语音包：普通话 7 款——小智、小暖、小澈、小糯、小夜、小燃、小艺；方言 8 款——东北话晓北、陕西话晓妮、川渝话川哥 / 幺妹、粤语晓曼 / 云龙、台湾腔晓臻 / 云哲。你可以说「换成小暖的声音」「用川渝话跟我说两句」，也可以点右侧「试听」挨个听样音。', 'happy');
    }
    const v = VOICES[vid];
    const say = v.group === 'dialect'
      ? v.sample
      : '好，我换成「' + v.name + '」来陪你，你听——' + String(v.sample).split(/[。！？]/)[0] + '。';
    return out(say, 'happy', [
      { tool: 'cabin.set_voice', args: { voice: vid } },
    ]);
  }

  /* 换形象 */
  if (/形象|样子|外观|造型|人物|角色|皮肤|猫耳|宇航员|团子|喵酱|星仔|团团|猫娘|机器人|原版|还原|换回小智|变回小智|变.{0,2}(猫|机器人|宇航|团子)/.test(noSpace) && !/场景|主题|光|颜色|灯光/.test(noSpace)) {
    if (/照片|相片|自拍|我自己/.test(noSpace)) {
      return out('想用你的照片生成全身 3D 形象的话，点右侧上方「换形象」，在上传区选一张正脸照就行。我会把脸贴到球面上，再从照片里提取发色、肤色和衣色，生成会说话、会唱歌、会跳舞的全身 3D 人形。', 'happy');
    }
    let aid = null;
    if (/猫|喵/.test(noSpace)) aid = 'cat';
    else if (/宇航|太空|星仔|头盔/.test(noSpace)) aid = 'astro';
    else if (/团子|团团|圆滚滚|包子|叶子/.test(noSpace)) aid = 'bun';
    else if (/机器人|原版|还原|默认|改回来|原来的|换回小智|变回小智/.test(noSpace)) aid = 'robot';
    if (!aid) {
      return out('我可以变成全身机甲小智、猫耳歌姬喵酱、小宇航员星仔、团子精灵团团，也可以在右侧上传照片生成全身 3D 人形。你想换哪个？', 'happy');
    }
    return out('好呀，我变成「' + AVATARS[aid].name + '」啦。', 'happy', [
      { tool: 'cabin.set_avatar', args: { avatar: aid } },
    ]);
  }

  /* 寒暄 */
  if (/^(你好|您好|嗨|哈喽|hello|hi|在吗|小智|早上好|晚上好|下午好)/i.test(noSpace) && noSpace.length <= 8 && !/放|歌|场景|亮|暗|几点|笑话|待机|暂停|继续|下一首|停/.test(noSpace)) {
    const name = state.userName ? '，' + state.userName : '';
    return out('你好呀' + name + '，我是小智，现在住在全息舱里。想听歌、换场景，还是聊聊天？', 'happy');
  }

  /* 时间 / 日期 / 天气 */
  if (/几点|什么时间|现在.*时间/.test(noSpace)) {
    const d = new Date();
    const mm = String(d.getMinutes()).padStart(2, '0');
    return out('现在是 ' + d.getHours() + ' 点 ' + mm + ' 分。', 'neutral');
  }
  if (/几号|星期几|周几|今天.*(日期|几月)/.test(noSpace)) {
    const d = new Date();
    const wd = ['日', '一', '二', '三', '四', '五', '六'][d.getDay()];
    return out('今天是 ' + (d.getMonth() + 1) + ' 月 ' + d.getDate() + ' 日，星期' + wd + '。', 'neutral');
  }
  if (/天气|气温|冷不冷|热不热|下雨/.test(noSpace)) {
    return out('我偷偷看了一眼窗外：晴，23 度，湿度 48%。不过这是演示天气，接上真实天气接口才会实时更新。很适合把音量调小一点，听首歌。', 'happy');
  }

  /* 笑话 */
  if (/笑话|逗我|讲个段子|开心一下|好笑/.test(noSpace)) {
    const jokes = [
      '为什么程序员总分不清万圣节和圣诞节？因为 Oct 31 等于 Dec 25。',
      '小智问音箱：你为什么总是回声很大？音箱说：因为我是「全息」舱，什么都得带点回响。',
      '有人问我全息舱里住的是谁，我说是小智；他问那歌词是谁唱的，我说也是小智——只是它今天不想开口。',
    ];
    return out(jokes[Math.floor(Math.random() * jokes.length)], 'happy');
  }

  /* 音乐控制 */
  if (EXT.active) {
    if (/系统伴唱|伴唱|退出伴唱|关掉伴唱|停止伴唱|取消伴唱/.test(noSpace)) {
      stopExtListen(false);
      return out('好，系统伴唱关掉了。', 'neutral');
    }
    if (/下一首|切歌|换一首|换首歌|跳过|换歌|暂停|先停一下|停一下|安静一下|别放了|继续|接着放|恢复播放/.test(noSpace)) {
      return out('现在开着「系统伴唱」，歌在音乐软件里放呢——切歌、暂停在那边操作就行，我这边一直跟着节拍动～', 'happy');
    }
    if (/什么歌|哪首歌|歌名|在放什么|放的什么/.test(noSpace)) {
      return out('现在开着「系统伴唱」，正跟着外面的音乐律动，歌名得看音乐软件那边啦～', 'happy');
    }
  }
  if (/下一首|切歌|换一首|换首歌|跳过|换歌/.test(noSpace)) {
    if (!state.musicActive) {
      return out('现在还没在放歌，先来一首《玻璃海》吧。', 'happy', [
        { tool: 'cabin.set_scene', args: { scene: TRACKS[0].scene } },
        { tool: 'cabin.music.play', args: { track: 0 } },
      ]);
    }
    return out('好，下一首。', 'happy', [{ tool: 'cabin.music.next', args: {} }]);
  }
  if (/暂停|先停一下|停一下|安静一下|别放了/.test(noSpace)) {
    if (!state.musicActive) return out('现在没有在放歌哦。', 'neutral');
    return out('好，先暂停。想继续的时候说「继续」就行。', 'neutral', [{ tool: 'cabin.music.pause', args: {} }]);
  }
  if (/^(继续|接着放|继续放|恢复播放)/.test(noSpace)) {
    if (!state.musicActive) return out('现在没有暂停的歌，要不要说「放首歌」？', 'neutral');
    return out('继续播放。', 'happy', [{ tool: 'cabin.music.resume', args: {} }]);
  }
  if (/停止播放|关掉音乐|关音乐|停止音乐|不要音乐/.test(noSpace)) {
    return out('好的，音乐关掉了。', 'neutral', [{ tool: 'cabin.music.stop', args: {} }]);
  }
  if (/什么歌|哪首歌|歌名|在放什么|放的什么|这首/.test(noSpace)) {
    if (EXT.active) return out('现在开着「系统伴唱」，正跟着外面的音乐律动，歌名得看音乐软件那边啦～', 'happy');
    if (!state.musicActive) return out('现在没有在放歌哦。说「放首歌」，我给你挑一首。', 'neutral');
    const ct = TRACKS[state.trackIdx];
    return out('现在放的是《' + ct.title + '》——' + (ct.kind === 'synth' ? (ct.tag || '原创伴奏') : trackSubtitle(ct)) + '。', 'happy');
  }
  /* 系统伴唱（v2.1）：开麦克风/屏幕采集要用户点一下授权，所以文字口令只做引导 */
  if (/系统伴唱|跟随系统|伴唱|外部音乐/.test(noSpace)) {
    openPlaylist();
    return out('系统伴唱要你点一下授权：点页面上的「系统伴唱」按钮，或者在歌单里点「开启系统伴唱」。之后你在网易云 / QQ 音乐里放歌，全息舱就跟着节拍和声音动啦。', 'happy');
  }
  /* 本机曲库（v2.1）：扫描音乐软件的下载目录 */
  if (/本机曲库|本机音乐|扫描本机|扫描音乐|本机歌曲/.test(noSpace)) {
    openPlaylist();
    loadDiskLibrary(true);
    return out('好，我让本地引擎扫一下你电脑上的音乐文件夹，歌单已经打开，扫到的歌会出现在「本机曲库」里。', 'happy');
  }
  /* 歌单（v2.0）：打开选歌面板 */
  if (/歌单|曲库|选歌|选首歌|挑首歌|打开歌单/.test(noSpace)) {
    openPlaylist();
    const nLib = TRACKS.filter((t) => t.kind === 'lib').length;
    const nDisk = TRACKS.filter((t) => t.kind === 'disk').length;
    return out('歌单打开啦：内置 ' + nLib + ' 首 CC 授权流行曲目、3 首原创伴奏' + (nDisk ? '，本机曲库 ' + nDisk + ' 首' : '，还能自动扫描本机音乐') + '。点一首就播，也可以说「来首流行歌」「放一首 Dirtbag」。', 'happy');
  }
  const byName = findTrackByText(noSpace, true);     // 句子里直接带了曲名 / 歌手名（如「放一首 Dirtbag」）
  if (byName >= 0 || /(放|来|听|播|换|点).*(歌|音乐|曲|玻璃海|星屑|电车|凌晨四点)|^放歌$|^听歌$|点歌|唱一首|唱首|来首|放首|听首/.test(noSpace)) {
    let idx = byName;
    if (idx < 0) {
      const pool = pickSongPool(noSpace);
      if (pool.length) idx = pool[Math.floor(Math.random() * pool.length)];
    }
    if (idx < 0 && /星屑|电车|星/.test(noSpace)) idx = 1;
    if (idx < 0 && /凌晨|四点|风/.test(noSpace)) idx = 2;
    if (idx < 0 && /玻璃海|海/.test(noSpace)) idx = 0;
    if (idx < 0) {
      /* 兜底：没在放歌时随机来一首曲库人声流行；正在放就顺延下一首 */
      const pop = [];
      TRACKS.forEach((t, i) => { if (t.kind === 'lib' && t.vocal) pop.push(i); });
      if (!state.musicActive && pop.length) idx = pop[Math.floor(Math.random() * pop.length)];
      else idx = state.musicActive ? (state.trackIdx + 1) % TRACKS.length : 0;
    }
    const t = TRACKS[idx];
    if (t.kind === 'synth') {
      return out('好呀，为你播放《' + t.title + '》，灯光切到「' + SCENES[t.scene].name + '」。', 'happy', [
        { tool: 'cabin.set_scene', args: { scene: t.scene } },
        { tool: 'cabin.music.play', args: { track: idx } },
      ]);
    }
    return out('好呀，为你播放《' + t.title + '》' + (t.kind === 'local' ? '（本机文件）。' : (t.kind === 'disk' ? '（本机曲库 · ' + (t.artist || '本机文件') + '）。' : '（' + (t.artist || '曲库') + ' · ' + (t.tag || '') + '）。')), 'happy', [
      { tool: 'cabin.music.play', args: t.id ? { track: idx, trackId: t.id } : { track: idx } },
    ]);
  }

  /* 场景 */
  const sceneWord = /场景|皮肤|主题|氛围|光|颜色|颜色/.test(noSpace);
  const sceneHit = pickScene(noSpace);
  if (sceneHit && (sceneWord || /极光|月夜|樱云|赛博|余晖|霓虹/.test(noSpace))) {
    const name = SCENES[sceneHit].name;
    return out('场景切到「' + name + '」了，看看舱里的光。', 'happy', [{ tool: 'cabin.set_scene', args: { scene: sceneHit } }]);
  }

  /* 亮度 */
  let bm = noSpace.match(/亮度.*?(\d{1,3})/);
  if (bm) {
    const v = clamp(Number(bm[1]), 20, 100);
    return out('亮度调到 ' + v + '% 了。', 'neutral', [{ tool: 'cabin.set_brightness', args: { value: v } }]);
  }
  if (/亮一点|亮一些|调亮|太暗|亮一|最亮/.test(noSpace)) {
    const v = clamp(state.brightness + 15, 20, 100);
    return out('亮度调到 ' + v + '% 了，这样看得更清楚。', 'happy', [{ tool: 'cabin.set_brightness', args: { value: v } }]);
  }
  if (/暗一点|暗一些|调暗|太亮|暗一|刺眼/.test(noSpace)) {
    const v = clamp(state.brightness - 15, 20, 100);
    return out('亮度调到 ' + v + '% 了，温柔一点。', 'neutral', [{ tool: 'cabin.set_brightness', args: { value: v } }]);
  }

  /* 待机 / 休眠 */
  if (/待机|睡觉|晚安|休息吧|休眠|先去睡|睡吧/.test(noSpace)) {
    return out('好，我先休息了。需要我的时候，叫一声小智就行。', 'sleepy', [
      { tool: 'cabin.music.stop', args: {} },
      { tool: 'cabin.set_mode', args: { mode: 'sleep' } },
    ]);
  }

  /* 表情 */
  if (/笑一个|笑一笑|开心|高兴|开心点/.test(noSpace)) {
    return out('嘿嘿，看见你我也很开心。', 'happy', [{ tool: 'cabin.set_emotion', args: { emotion: 'happy' } }]);
  }
  if (/难过|伤心|委屈|沮丧/.test(noSpace)) {
    return out('怎么啦？我陪你待一会儿。', 'sad', [{ tool: 'cabin.set_emotion', args: { emotion: 'sad' } }]);
  }
  if (/惊讶|吓一跳|吃惊|震惊/.test(noSpace)) {
    return out('哇，真的吗？', 'surprised', [{ tool: 'cabin.set_emotion', args: { emotion: 'surprised' } }]);
  }
  if (/思考|想一想|想想|想想吧/.test(noSpace)) {
    return out('嗯……让我想想。', 'thinking', [{ tool: 'cabin.set_emotion', args: { emotion: 'thinking' } }]);
  }

  const fb = FALLBACKS[fallbackIdx++ % FALLBACKS.length];
  return out(fb, 'neutral');
}

/* ---------------- 回合流程 ---------------- */
function setBusyUI(busy) {
  $$('#quickRow .chip').forEach((c) => { c.disabled = busy; });
  sendBtn.disabled = busy;
  if (busy) demoBtn.disabled = true;
}

function finishTurn() {
  state.busy = false;
  setBusyUI(false);
  if (state.sleepPending) {
    state.sleepPending = false;
    setState('sleeping');
    hideBubble(600);
    return;
  }
  if (state.state === 'speaking' || state.state === 'thinking' || state.state === 'listening') setState('idle');
  hideBubble(1100);
}

async function handleUserText(raw) {
  const text = String(raw || '').trim();
  if (!text) return false;
  if (state.busy) { toast('小智正在回应，稍等一下～'); return false; }

  if (state.mode === 'bridge') return bridgeSendText(text);

  /* 从休眠唤醒 */
  const wasSleeping = state.state === 'sleeping';
  if (wasSleeping) { state.sleepPending = false; setState('idle'); setEmotion('neutral'); }

  hideBubble(0);
  addMsg('user', text);

  state.busy = true;
  setBusyUI(true);
  setState('listening');
  await sleep(240);
  setState('thinking');
  const res = mockThink(text, wasSleeping);
  await sleep(480);
  for (const t of res.tools) {
    await sleep(110);
    execTool(t.tool, t.args);
  }
  if (res.emotion) setEmotion(res.emotion);
  /* 先按方言包改写说法，再按情绪 + 语音包口吻补语气；文字 = 播报内容 */
  const say = flavorReply(localizeReply(res.say, state.voice), state.voice, res.emotion);
  addMsg('ai', say, res.emotion);
  await speak(say, { emotion: res.emotion });
  finishTurn();
  return true;
}

/* ---------------- 自动演示 ---------------- */
const DEMO_STEPS = [
  '你好小智',
  '放一首《玻璃海》',
  '换成极光场景',
  '再亮一点',
  '讲个笑话',
  '现在几点',
  '下一首',
  '待机',
];
let demoRunning = false;
async function runDemo() {
  if (demoRunning) return;
  if (state.mode === 'bridge') { toast('自动演示仅在「本地演示」模式下可用'); return; }
  demoRunning = true;
  demoBtn.disabled = true;
  demoBtn.textContent = '演示中…';
  for (const step of DEMO_STEPS) {
    if (state.state === 'sleeping') { setState('idle'); }
    const ok = await handleUserText(step);
    if (ok === false) break;
    await sleep(420);
  }
  demoRunning = false;
  demoBtn.disabled = false;
  demoBtn.textContent = '▶ 自动演示';
}

/* ---------------- 语音输入（Web Speech API） ---------------- */
function initMic() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) {
    micBtn.addEventListener('click', () => toast('当前浏览器不支持语音输入，请用 Chrome / Edge，或直接打字'));
    return;
  }
  let recog = null;
  let recognizing = false;
  let finalText = '';

  const start = () => {
    if (state.busy) { toast('小智正在回应，稍等一下～'); return; }
    try {
      recog = new SR();
      recog.lang = 'zh-CN';
      recog.interimResults = true;
      recog.continuous = false;
      recog.maxAlternatives = 1;
      finalText = '';
      recog.onstart = () => {
        recognizing = true;
        micBtn.classList.add('recording');
        if (state.state === 'sleeping') { state.sleepPending = false; setEmotion('neutral'); }
        setState('listening');
        showBubble('正在聆听…', '你');
      };
      recog.onresult = (e) => {
        let interim = '';
        for (let i = e.resultIndex; i < e.results.length; i++) {
          const r = e.results[i];
          if (r.isFinal) finalText += r[0].transcript;
          else interim += r[0].transcript;
        }
        const txt = (finalText + interim).trim();
        if (txt) showBubble(txt, '你');
      };
      recog.onerror = (e) => {
        recognizing = false;
        micBtn.classList.remove('recording');
        if (e.error === 'not-allowed' || e.error === 'service-not-allowed') toast('麦克风权限被拒绝，请在浏览器地址栏允许麦克风');
        else if (e.error === 'no-speech') toast('没有听到声音，再试一次');
        else if (e.error !== 'aborted') toast('语音识别出错：' + e.error);
      };
      recog.onend = () => {
        recognizing = false;
        micBtn.classList.remove('recording');
        const txt = finalText.trim();
        if (txt) { hideBubble(0); handleUserText(txt); }
        else if (!state.busy && state.state === 'listening') { setState('idle'); hideBubble(250); }
      };
      recog.start();
    } catch (err) {
      recognizing = false;
      micBtn.classList.remove('recording');
      toast('无法启动语音输入');
    }
  };

  micBtn.addEventListener('click', () => {
    if (recognizing && recog) { try { recog.stop(); } catch (e) { /* ignore */ } return; }
    start();
  });
}

/* ---------------- 桥接模式（WebSocket） ---------------- */
let ws = null;
function setConn(kind, text) {
  connChip.classList.remove('bridge', 'off');
  if (kind) connChip.classList.add(kind);
  connText.textContent = text;
}

function disconnectBridge() {
  if (ws) {
    try { ws.onclose = null; ws.close(); } catch (e) { /* ignore */ }
    ws = null;
  }
}

function connectBridge(url) {
  disconnectBridge();
  setConn('bridge', '正在连接桥接…');
  try {
    ws = new WebSocket(url);
  } catch (e) {
    setConn('off', '桥接地址无效');
    return;
  }
  ws.onopen = () => {
    ws.send(JSON.stringify({ type: 'hello', role: 'display' }));
    setConn('bridge', '桥接已连接');
    toast('桥接服务已连接');
  };
  ws.onclose = () => {
    ws = null;
    setConn('off', '桥接已断开');
    state.busy = false;
    setBusyUI(false);
  };
  ws.onerror = () => { setConn('off', '桥接连接失败'); };
  ws.onmessage = (ev) => {
    try { handleBridgeEvent(JSON.parse(ev.data)); } catch (e) { console.warn('[bridge] bad message', e); }
  };
}

function bridgeSendText(text) {
  if (!ws || ws.readyState !== 1) {
    addMsg('note', '未发送：桥接服务尚未连接');
    toast('桥接未连接，请先点击「连接」');
    return false;
  }
  if (state.state === 'sleeping') { state.sleepPending = false; setState('idle'); }
  state.busy = true;
  setBusyUI(true);
  setState('thinking');
  hideBubble(0);
  ws.send(JSON.stringify({ type: 'user_text', text }));
  return true;
}

function handleBridgeEvent(ev) {
  if (!ev || !ev.type) return;
  switch (ev.type) {
    case 'state':
      if (STATE_CN[ev.value]) {
        setState(ev.value);
        if (ev.value === 'idle') { state.busy = false; setBusyUI(false); hideBubble(900); }
        if (ev.value === 'sleeping') { state.busy = false; setBusyUI(false); hideBubble(600); }
      }
      break;
    case 'stt':
      addMsg('user', ev.text);
      showBubble(ev.text, '你');
      break;
    case 'emotion':
      if (FACE[ev.value]) setEmotion(ev.value);
      break;
    case 'mouth': {
      // 实机 / 服务端推来的音频包络：{"type":"mouth","amp":0.62}
      const amp = Number(ev.amp != null ? ev.amp : ev.value);
      if (!Number.isNaN(amp)) {
        state.mouthOverride = clamp(amp, 0, 1);
        state.mouthOverrideAt = performance.now();
      }
      break;
    }
    case 'tool':
      execTool(ev.name, ev.args || {});
      break;
    case 'tts':
      if (ev.state === 'start') {
        state.busy = true;
        setState('speaking');
        hideBubble(0);
      } else if (ev.state === 'sentence_start') {
        const emo = ev.emotion || state.emotion;
        const say = flavorReply(localizeReply(ev.text, state.voice), state.voice, emo);
        addMsg('ai', say, emo);
        showBubble(say, '小智');
        bridgeSpeakText(say, emo);
      } else if (ev.state === 'stop') {
        state.busy = false;
        setBusyUI(false);
        setState(state.sleepPending ? 'sleeping' : 'idle');
        state.sleepPending = false;
        hideBubble(1000);
      }
      break;
    case 'tool_result':
      /* 可选：上游工具返回结果，仅记录 */
      break;
    default:
      break;
  }
}

/* ---------------- 拟人动作驱动：口型 / 音节脉冲 / 唱歌状态 ---------------- */
let ampCur = 0, ampShown = -1, pulse = 0, animLast = 0;
let singWide = 0, shapeCur = 0;   // 唱歌元音口型：目标（展唇 + / 圆唇 −）与平滑值

function isSinging() {
  if (state.state !== 'idle') return false;
  if (EXT.active) return true;                 // v2.1 系统伴唱：跟随外部音乐，不需要是本页在放歌
  return state.musicActive && !state.musicPaused;
}

let singAmpNow = 0;   // 当前音节重音（传给舞台灯柱，让灯柱跟歌词重音起伏）

function syncSinging() {
  const on = isSinging();
  document.body.classList.toggle('singing', on);
  if (A3D) A3D.setSinging(on);
  if (EXT.active) {
    /* 系统伴唱：外部音乐由音乐软件播放，这里不启动任何音源，只保证合成伴奏 / audio 静音 */
    musicHalt();
    const ea = PLAYER.audio;
    if (ea && !ea.paused) { try { ea.pause(); } catch (e) { /* ignore */ } }
    return;
  }
  const audioMode = isAudioTrack();
  if (on && !audioMode) musicResume(); else musicHalt();   // 合成伴奏只给原创曲目；真实歌曲走 <audio>
  if (audioMode) {
    const a = PLAYER.audio;
    if (a) {
      if (on) { if (a.paused) playAudioSafe(); }
      else if (!a.paused) { try { a.pause(); } catch (e) { /* ignore */ } }
    }
  }
}

function pulseSpeech() { pulse = 1; }

function speechTarget(t) {
  singAmpNow = 0;
  // 真实语音包播放时的音频包络优先（WebAudio Analyser，220ms 内有效）；v1.9 说话也带元音口型
  if (TTS.playing && performance.now() - TTS.ampAt < 220) { singWide = TTS.wide; return clamp(0.12 + TTS.amp, 0, 1); }
  // 桥接端 / 实机推来的真实音频能量优先（150ms 内有效）
  if (performance.now() - state.mouthOverrideAt < 150) { singWide = 0; return state.mouthOverride; }
  if (state.state === 'speaking') {
    singWide = 0;
    const syl = Math.abs(Math.sin(t * 11.2 + Math.sin(t * 3.3) * 1.7));
    return clamp(0.28 + 0.5 * syl + pulse * 0.4, 0, 1);
  }
  if (EXT.active && state.state === 'idle') {
    // v2.1 系统伴唱：口型 / 元音 / 重拍全部来自外部音乐的分析结果
    singWide = EXT.wide;
    singAmpNow = EXT.beatPulse;
    return clamp(EXT.amp, 0, 1);
  }
  if (isSinging()) {
    // 唱歌：按歌词逐字音节驱动的包络（音节中间张开、字与字之间收唇、句尾换气），
    // 同一音节内再带元音口型（宽 / 圆），口型和歌词语速、节拍对齐
    const env = singEnvelope(musicNow());
    singWide = env.wide;
    singAmpNow = env.amp;
    return env.amp;
  }
  singWide = 0;
  return 0;
}

function updateMouthVisual(a) {
  const active = state.state === 'speaking' || isSinging();
  const f = state.face || FACE.neutral;
  if (active && a > 0.07) {
    const w = 15 + 9 * a, h = 3 + 12 * a;
    mouth.setAttribute('d',
      'M' + (100 - w).toFixed(1) + ' 140 Q100 ' + (140 - h).toFixed(1) + ' ' + (100 + w).toFixed(1) + ' 140 ' +
      'Q100 ' + (140 + h * 1.15).toFixed(1) + ' ' + (100 - w).toFixed(1) + ' 140 Z');
  } else {
    mouth.setAttribute('d', f.mouth);
  }
}

function animTick(ts) {
  requestAnimationFrame(animTick);
  const t = ts * 0.001;
  const dt = Math.min(0.05, animLast ? t - animLast : 0.016);
  animLast = t;
  pulse = Math.max(0, pulse - dt * 3.4);
  const singing = isSinging();
  const target = speechTarget(t);
  ampCur += (target - ampCur) * Math.min(1, dt * (singing ? 38 : 16));   // 唱歌收放更快，咬字更清楚
  shapeCur += (singWide - shapeCur) * Math.min(1, dt * (singing ? 18 : 13));
  if (Math.abs(ampCur - ampShown) > 0.03) {
    ampShown = ampCur;
    avatarWrap.style.setProperty('--amp', ampCur.toFixed(2));
    updateMouthVisual(ampCur);
  }
  if (A3D) {
    A3D.setMouth(ampCur, shapeCur);
    if (singing) {
      if (EXT.active) A3D.setBeat(EXT.beatSec, EXT.beatPulse);
      else A3D.setBeat(musicNow(), singAmpNow);
    }
  }
}

/* ---------------- 发音人 UI ---------------- */
function buildVoiceOptions() {
  voiceSel.innerHTML = '';
  const ids = Object.keys(VOICES);
  const mand = ids.filter((id) => (VOICES[id].group || 'mandarin') === 'mandarin');
  const dial = ids.filter((id) => VOICES[id].group === 'dialect');
  const groups = [
    { label: '普通话 · ' + mand.length + ' 款', list: mand },
    { label: '方言 · ' + dial.length + ' 款（东北 / 陕西 / 川渝 / 粤语 / 台湾）', list: dial },
  ];
  groups.forEach((g) => {
    if (!g.list.length) return;
    const og = document.createElement('optgroup');
    og.label = g.label;
    g.list.forEach((id) => {
      const v = VOICES[id];
      const opt = document.createElement('option');
      opt.value = id;
      opt.textContent = v.emoji + ' ' + v.name + ' — ' + v.desc;
      opt.title = v.engine + ' · ' + v.rate + ' / ' + v.pitch;
      og.appendChild(opt);
    });
    voiceSel.appendChild(og);
  });
}

/* ---------------- 形象：全身 3D 角色 + 照片 → 全身 3D 人形 ---------------- */
const PHOTO_SIZE = 440;
let photoRaw = null;        // 440×440：球面映射后、未着色的原始像素（作为脸部贴片）
let pendAvatar = null;      // 弹窗里待应用的角色 id
let pendPhotoRaw = null;    // 弹窗里新生成的照片原始像素
let pendFile = null;        // 最近一次选择的照片文件（切换抠背景时重算）

/* 从照片里提取配色：上=头发、中=肤色、下=衣服，再提亮/加饱和，适配全息舞台 */
function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
  let h = 0, s = 0;
  const l = (mx + mn) / 2;
  if (mx !== mn) {
    const d = mx - mn;
    s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
    if (mx === r) h = (g - b) / d + (g < b ? 6 : 0);
    else if (mx === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h /= 6;
  }
  return [h, s, l];
}
function hslToRgb(h, s, l) {
  const hue = (p, q, t) => {
    if (t < 0) t += 1; if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  if (s === 0) { const v = Math.round(l * 255); return [v, v, v]; }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [Math.round(hue(p, q, h + 1 / 3) * 255), Math.round(hue(p, q, h) * 255), Math.round(hue(p, q, h - 1 / 3) * 255)];
}
function tuneColor(rgb, satMin, lMin, lMax) {
  const [h, s, l] = rgbToHsl(rgb[0], rgb[1], rgb[2]);
  const out = hslToRgb(h, clamp(Math.max(s, satMin), 0, 0.9), clamp(l, lMin, lMax));
  return '#' + out.map((v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0')).join('');
}
function regionAvg(d, w, h, x0, y0, x1, y1) {
  let r = 0, g = 0, b = 0, n = 0;
  const xa = Math.floor(x0 * w), xb = Math.floor(x1 * w), ya = Math.floor(y0 * h), yb = Math.floor(y1 * h);
  for (let y = ya; y < yb; y += 2) {
    for (let x = xa; x < xb; x += 2) {
      const i = (y * w + x) * 4;
      if (d[i + 3] < 140) continue;
      r += d[i]; g += d[i + 1]; b += d[i + 2]; n++;
    }
  }
  return n > 12 ? [r / n, g / n, b / n] : null;
}
function extractPalette(src) {
  const w = src.width, h = src.height;
  let d;
  try { d = src.getContext('2d').getImageData(0, 0, w, h).data; } catch (e) { return Object.assign({}, DEFAULT_PHOTO_PALETTE); }
  const top = regionAvg(d, w, h, 0.22, 0.03, 0.78, 0.19) || regionAvg(d, w, h, 0.2, 0.04, 0.8, 0.3);
  const mid = regionAvg(d, w, h, 0.38, 0.36, 0.62, 0.5) || regionAvg(d, w, h, 0.3, 0.3, 0.7, 0.55);
  const low = regionAvg(d, w, h, 0.16, 0.76, 0.84, 0.96) || regionAvg(d, w, h, 0.15, 0.66, 0.85, 0.95);
  return {
    hair: top ? tuneColor(top, 0.34, 0.16, 0.46) : DEFAULT_PHOTO_PALETTE.hair,
    skin: mid ? tuneColor(mid, 0.32, 0.64, 0.88) : DEFAULT_PHOTO_PALETTE.skin,
    outfit: low ? tuneColor(low, 0.5, 0.34, 0.58) : DEFAULT_PHOTO_PALETTE.outfit,
    outfit2: low ? tuneColor(low, 0.58, 0.24, 0.42) : DEFAULT_PHOTO_PALETTE.outfit2,
    pants: low ? tuneColor(low, 0.3, 0.14, 0.3) : DEFAULT_PHOTO_PALETTE.pants,
    shoes: low ? tuneColor(low, 0.18, 0.72, 0.9) : DEFAULT_PHOTO_PALETTE.shoes,
  };
}

/* 弹窗里的全身 3D 预览同步 */
function syncPreview3D(id) {
  const av = AVATARS[id] || AVATARS.robot;
  if (pvName) pvName.textContent = av.name;
  if (pvDesc) pvDesc.textContent = av.desc + '：头、躯干、双臂、双腿完整建模，会做全身拟人动作。';
  if (!PV3D) return;
  if (id === 'photo') {
    const raw = pendPhotoRaw || photoRaw || null;
    const pal = pendPhotoPalette || photoPalette || (raw ? extractPalette(raw) : DEFAULT_PHOTO_PALETTE);
    PV3D.setPhoto(raw ? { faceCanvas: raw, palette: pal } : null);
    PV3D.setAvatar('photo');
  } else {
    PV3D.setAvatar(id);
  }
}

function updateCastUI() {
  const av = AVATARS[state.avatar] || AVATARS.robot;
  avatarNameTxt.textContent = av.name;
  castThumb.innerHTML = '';
  if (state.avatar === 'photo') {
    const img = document.createElement('img');
    img.alt = '我的照片头像';
    try { img.src = headPhoto.toDataURL('image/png'); castThumb.appendChild(img); }
    catch (e) { castThumb.textContent = av.emoji; }
    castThumb.style.background = 'rgba(8,14,30,.92)';
  } else {
    castThumb.textContent = av.emoji;
    castThumb.style.background = '';
  }
}

function applyAvatar(id, silent) {
  if (!AVATARS[id]) return false;
  if (id === 'photo' && !photoRaw) { toast('还没有照片，先点「换形象」上传一张'); return false; }
  state.avatar = id;
  document.body.dataset.avatar = id;
  holoAvatar.dataset.avatar = id;
  rigAvatar.dataset.shape = id;
  if (id === 'photo') {
    if (!photoPalette) photoPalette = extractPalette(photoRaw);
    if (A3D) A3D.setPhoto({ faceCanvas: photoRaw, palette: photoPalette });
    renderPhotoHead();          // 降级头壳 + 聊天缩略图
    if (A3D) A3D.setAvatar('photo');
  } else if (A3D) {
    A3D.setAvatar(id);
  }
  try {
    localStorage.setItem('holo_avatar', id);
    if (id === 'photo') {
      localStorage.setItem('holo_photo', photoRaw.toDataURL('image/png'));
      localStorage.setItem('holo_photo_palette', JSON.stringify(photoPalette));
    }
  } catch (e) { /* 本地存储满了就不持久化照片，运行时仍然生效 */ }
  updateCastUI();
  if (!silent) toast('全身 3D 形象 → ' + (AVATARS[id].emoji || '') + ' ' + AVATARS[id].name);
  return true;
}

/* --- 照片处理：方形裁切 → 纯色背景抠除 → 球面经纬映射 → 立体明暗 + 全息边缘光 --- */
function loadImageFromFile(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('image decode failed')); };
    img.src = url;
  });
}

function cropSquareSource(img, size) {
  const iw = img.naturalWidth || img.width, ih = img.naturalHeight || img.height;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  const s = Math.min(iw, ih);
  const sx = (iw - s) / 2;
  // 竖图把取景框往上挪，优先保住人脸；横图取正中
  const sy = ih > iw ? (ih - s) * 0.22 : (ih - s) / 2;
  g.drawImage(img, sx, sy, s, s, 0, 0, size, size);
  return c;
}

function cutoutBackground(canvas) {
  const w = canvas.width, h = canvas.height;
  const g = canvas.getContext('2d');
  const img = g.getImageData(0, 0, w, h);
  const d = img.data;

  // 用四个角的 16×16 色块估计背景色；取最接近的两个角做主背景，
  // 这样即使人物头发/肩膀贴到某个角，也不会把主体误判成背景
  const patch = 16;
  const corners = [[0, 0], [w - patch, 0], [0, h - patch], [w - patch, h - patch]];
  const stats = corners.map(([ox, oy]) => {
    let r = 0, gg = 0, b = 0, c = 0;
    for (let y = oy; y < oy + patch; y += 2) {
      for (let x = ox; x < ox + patch; x += 2) {
        const i = (y * w + x) * 4;
        r += d[i]; gg += d[i + 1]; b += d[i + 2]; c += 1;
      }
    }
    return { r: r / c, g: gg / c, b: b / c };
  });
  let bi = 0, bj = 1, bestD = Infinity;
  for (let i = 0; i < 4; i++) {
    for (let j = i + 1; j < 4; j++) {
      const dr = stats[i].r - stats[j].r, dg = stats[i].g - stats[j].g, db = stats[i].b - stats[j].b;
      const dist = dr * dr + dg * dg + db * db;
      if (dist < bestD) { bestD = dist; bi = i; bj = j; }
    }
  }
  const ar = (stats[bi].r + stats[bj].r) / 2;
  const ag = (stats[bi].g + stats[bj].g) / 2;
  const ab = (stats[bi].b + stats[bj].b) / 2;
  let varr = 0, vn = 0;
  for (const ci of [bi, bj]) {
    const [ox, oy] = corners[ci];
    for (let y = oy; y < oy + patch; y += 2) {
      for (let x = ox; x < ox + patch; x += 2) {
        const i = (y * w + x) * 4;
        const dr = d[i] - ar, dg = d[i + 1] - ag, db = d[i + 2] - ab;
        varr += dr * dr + dg * dg + db * db; vn += 1;
      }
    }
  }
  const std = Math.sqrt(varr / Math.max(1, vn));
  if (std > 40) return { done: false, std: std };

  const thr = Math.max(34, Math.min(82, 28 + std * 1.9));
  const thr2 = thr * thr;
  const visited = new Uint8Array(w * h);
  const stack = [];
  const push = (x, y) => {
    const idx = y * w + x;
    if (visited[idx]) return;
    const i = idx * 4;
    const dr = d[i] - ar, dg = d[i + 1] - ag, db = d[i + 2] - ab;
    if (dr * dr + dg * dg + db * db > thr2) return;
    visited[idx] = 1;
    stack.push(idx);
  };
  for (let x = 0; x < w; x++) { push(x, 0); push(x, h - 1); }
  for (let y = 0; y < h; y++) { push(0, y); push(w - 1, y); }
  while (stack.length) {
    const idx = stack.pop();
    const x = idx % w, y = (idx - x) / w;
    d[idx * 4 + 3] = 0;
    if (x > 0) push(x - 1, y);
    if (x < w - 1) push(x + 1, y);
    if (y > 0) push(x, y - 1);
    if (y < h - 1) push(x, y + 1);
  }
  // 羽化边缘一圈，避免剪影生硬
  const alpha = new Uint8ClampedArray(w * h);
  for (let i = 0; i < w * h; i++) alpha[i] = d[i * 4 + 3];
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      if (alpha[i] === 0) continue;
      const around = alpha[i - 1] + alpha[i + 1] + alpha[i - w] + alpha[i + w];
      if (around < 4 * 255) d[i * 4 + 3] = Math.round((alpha[i] * 2 + around) / 6);
    }
  }
  g.putImageData(img, 0, 0);
  return { done: true, thr: thr };
}

function buildSphereRaw(srcCanvas) {
  const S = PHOTO_SIZE, R = 206, cx = S / 2, cy = S / 2;
  const out = document.createElement('canvas');
  out.width = out.height = S;
  const octx = out.getContext('2d');
  const outImg = octx.createImageData(S, S);
  const od = outImg.data;
  const sw = srcCanvas.width, sh = srcCanvas.height;
  const sd = srcCanvas.getContext('2d').getImageData(0, 0, sw, sh).data;
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const nx = (x + 0.5 - cx) / R, ny = (y + 0.5 - cy) / R;
      const rr = Math.sqrt(nx * nx + ny * ny);
      if (rr >= 1) continue;
      const z = Math.sqrt(1 - rr * rr);
      // 可见半球按经度/纬度展开：中间不变形，两侧与上下自然收拢成球
      const lon = Math.atan2(nx, z);
      const lat = Math.asin(clamp(ny, -1, 1));
      const u = 0.5 + (lon / (Math.PI / 2)) * 0.40;
      const v = 0.5 + (lat / (Math.PI / 2)) * 0.46;
      if (u < 0 || u > 1 || v < 0 || v > 1) continue;
      const sx = Math.min(sw - 1, Math.floor(u * sw));
      const sy = Math.min(sh - 1, Math.floor(v * sh));
      const si = (sy * sw + sx) * 4, oi = (y * S + x) * 4;
      od[oi] = sd[si]; od[oi + 1] = sd[si + 1]; od[oi + 2] = sd[si + 2];
      const aa = rr > 0.985 ? (1 - rr) / 0.015 : 1;
      od[oi + 3] = Math.round(sd[si + 3] * aa);
    }
  }
  octx.putImageData(outImg, 0, 0);
  return out;
}

function shadePhotoTo(ctx, size, raw, col1, col2) {
  const S = raw.width;
  const src = raw.getContext('2d').getImageData(0, 0, S, S).data;
  const img = ctx.createImageData(size, size);
  const od = img.data;
  const R = 206, cx = S / 2, cy = S / 2;
  const c1 = hexToRgb(col1), c2 = hexToRgb(col2);
  const scale = S / size;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const sx = Math.min(S - 1, Math.floor((x + 0.5) * scale));
      const sy = Math.min(S - 1, Math.floor((y + 0.5) * scale));
      const si = (sy * S + sx) * 4;
      const a = src[si + 3];
      if (!a) continue;
      const nx = (sx + 0.5 - cx) / R, ny = (sy + 0.5 - cy) / R;
      const rr = Math.min(1, Math.sqrt(nx * nx + ny * ny));
      const z = Math.sqrt(1 - rr * rr);
      const shade = 0.52 + 0.48 * z;                    // 球面立体明暗
      const hx = nx + 0.34, hy = ny + 0.38;
      const spec = Math.max(0, 1 - (hx * hx + hy * hy) / 0.11);   // 左上高光
      const rim = Math.pow(rr, 5) * 0.8;                 // 全息边缘光
      const foot = Math.max(0, ny - 0.25) * 0.5;         // 底部副色
      let r = src[si] * shade + 255 * spec * 0.4 + c1[0] * rim;
      let g = src[si + 1] * shade + 255 * spec * 0.4 + c1[1] * rim;
      let b = src[si + 2] * shade + 255 * spec * 0.4 + c1[2] * rim;
      r = r * (1 - foot * 0.3) + c2[0] * foot * 0.35;
      g = g * (1 - foot * 0.3) + c2[1] * foot * 0.35;
      b = b * (1 - foot * 0.3) + c2[2] * foot * 0.35;
      if ((sy % 4) === 0) { r *= 0.9; g *= 0.9; b *= 0.9; }   // 扫描线
      const oi = (y * size + x) * 4;
      od[oi] = clamp(Math.round(r), 0, 255);
      od[oi + 1] = clamp(Math.round(g), 0, 255);
      od[oi + 2] = clamp(Math.round(b), 0, 255);
      od[oi + 3] = a;
    }
  }
  ctx.clearRect(0, 0, size, size);
  ctx.putImageData(img, 0, 0);
}

function renderPhotoHead() {
  if (!photoRaw) return;
  const sc = SCENES[state.scene];
  shadePhotoTo(photoCtx, PHOTO_SIZE, photoRaw, sc.color, sc.color2);
  if (state.avatar === 'photo') updateCastUI();
}

function showPhotoPreview(raw) {
  const sc = SCENES[state.scene];
  shadePhotoTo(photoPrevCtx, photoPreview.width, raw, sc.color, sc.color2);
  photoPreviewBox.classList.remove('hidden');
}

async function handlePhotoFile(file) {
  if (!file) return;
  if (!/^image\//.test(file.type || '')) { toast('请选择图片文件（JPG / PNG / WebP）'); return; }
  if (file.size > 12 * 1024 * 1024) { toast('图片有点大，请选 12MB 以内的照片'); return; }
  pendFile = file;
  try {
    const img = await loadImageFromFile(file);
    const src = cropSquareSource(img, 520);
    let cut = { done: false };
    if (photoCutout.checked) cut = cutoutBackground(src);
    pendPhotoRaw = buildSphereRaw(src);
    pendPhotoPalette = extractPalette(src);
    pendAvatar = 'photo';
    showPhotoPreview(pendPhotoRaw);
    photoCutInfo.textContent = (photoCutout.checked
      ? (cut.done ? '已抠除纯色背景（阈值 ' + Math.round(cut.thr) + '）' : '背景较花，保留原背景')
      : '保留原背景') + ' · 已提取发色/衣色';
    selectCard('photo');
    syncPreview3D('photo');
    avatarApply.disabled = false;
    avatarHint.textContent = '全身 3D 形象已生成 · 点「应用形象」生效';
  } catch (e) {
    toast('照片处理失败，换一张试试');
  }
}

/* --- 弹窗 --- */
function buildAvatarGrid() {
  avatarGrid.innerHTML = '';
  Object.keys(AVATARS).forEach((id) => {
    const av = AVATARS[id];
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'av-card';
    card.dataset.id = id;
    card.innerHTML = '<i class="av-check">✓</i><span class="av-icon">' + av.emoji + '</span><b>' + av.short + '</b><i>' + av.desc + '</i>';
    card.addEventListener('click', () => {
      pendAvatar = id;
      selectCard(id);
      syncPreview3D(id);
      if (id === 'photo') {
        const raw = pendPhotoRaw || photoRaw;
        if (raw) {
          showPhotoPreview(pendPhotoRaw || photoRaw);
          avatarApply.disabled = false;
          avatarHint.textContent = '将用照片生成全身 3D 人形（预览可拖动视角外的自动展示）';
        } else {
          avatarApply.disabled = true;
          avatarHint.textContent = '点下方上传一张照片，会生成全身 3D 人形（当前为占位预览）';
          photoDrop.classList.add('drag');
          setTimeout(() => photoDrop.classList.remove('drag'), 900);
        }
      } else {
        avatarApply.disabled = false;
        avatarHint.textContent = '将切换为：' + av.name + '（全身 3D）';
      }
    });
    avatarGrid.appendChild(card);
  });
}

function selectCard(id) {
  $$('#avatarGrid .av-card').forEach((c) => c.classList.toggle('sel', c.dataset.id === id));
}

function openAvatarModal() {
  const valid = state.avatar !== 'photo' || !!photoRaw;
  pendAvatar = valid ? state.avatar : null;
  pendPhotoRaw = photoRaw;
  pendPhotoPalette = photoPalette;
  if (photoRaw) showPhotoPreview(photoRaw); else photoPreviewBox.classList.add('hidden');
  if (state.avatar !== 'photo') photoCutInfo.textContent = '';
  if (PV3D) PV3D.setActive(true);
  selectCard(pendAvatar || 'photo');
  syncPreview3D(pendAvatar || 'photo');
  avatarApply.disabled = !(pendAvatar && (pendAvatar !== 'photo' || pendPhotoRaw));
  avatarHint.textContent = '当前：' + AVATARS[state.avatar].name;
  avatarModal.classList.remove('hidden');
}

function closeAvatarModal() {
  avatarModal.classList.add('hidden');
  if (PV3D) PV3D.setActive(false);
}

function applyPendingAvatar() {
  const id = pendAvatar;
  if (!id) return;
  if (id === 'photo') {
    if (!pendPhotoRaw) { toast('先上传一张照片生成全身 3D 形象'); return; }
    photoRaw = pendPhotoRaw;
    photoPalette = pendPhotoPalette || extractPalette(photoRaw);
    state.photoRaw = photoRaw;
  }
  if (execTool('cabin.set_avatar', { avatar: id })) closeAvatarModal();
}

function loadSavedPhoto(dataUrl) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas');
      c.width = c.height = PHOTO_SIZE;
      c.getContext('2d').drawImage(img, 0, 0, PHOTO_SIZE, PHOTO_SIZE);
      resolve(c);
    };
    img.onerror = () => resolve(null);
    img.src = dataUrl;
  });
}

/* ---------------- 粒子特效 ---------------- */
const ctx = fx.getContext('2d');
let particles = [];
let confetti = [];      // v1.9：放歌时台上飘落的彩带
let FW = 0, FH = 0;
let scenesRgb = hexToRgb(SCENES.aurora.color);

function hexToRgb(hex) {
  const h = hex.replace('#', '');
  const n = parseInt(h.length === 3 ? h.split('').map((c) => c + c).join('') : h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function resizeFx() {
  const rect = stage.getBoundingClientRect();
  if (rect.width < 10 || rect.height < 10) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  FW = rect.width;
  FH = rect.height;
  fx.width = Math.round(FW * dpr);
  fx.height = Math.round(FH * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  scenesRgb = hexToRgb(SCENES[state.scene].color);
  initParticles();
}

function spawnParticle(anywhere) {
  return {
    x: Math.random() * FW,
    y: anywhere ? Math.random() * FH : FH + 8,
    r: 0.7 + Math.random() * 2.3,
    vy: 0.06 + Math.random() * 0.32,
    vx: (Math.random() - 0.5) * 0.16,
    a: 0.1 + Math.random() * 0.42,
    seed: Math.random() * Math.PI * 2,
    sp: 0.6 + Math.random() * 1.6,
  };
}
function initParticles() {
  particles = [];
  const count = Math.max(26, Math.min(72, Math.round((FW * FH) / 16000)));
  for (let i = 0; i < count; i++) particles.push(spawnParticle(true));
}

let fxLast = 0;
function spawnConfetti() {
  const pal = [SCENES[state.scene].color, SCENES[state.scene].color2, '#ffffff', '#fde68a'];
  return {
    x: Math.random() * FW, y: -14,
    vx: (Math.random() - 0.5) * 46 * (FW / 700 || 1),
    vy: 46 + Math.random() * 78,
    w: 4 + Math.random() * 5, h: 2 + Math.random() * 3.4,
    rot: Math.random() * 6.283, vr: (Math.random() - 0.5) * 7,
    col: pal[Math.floor(Math.random() * pal.length)],
    seed: Math.random() * 6.283,
  };
}
function drawFx(ts) {
  requestAnimationFrame(drawFx);
  if (!FW || !FH) return;
  const brand = hexToRgb(SCENES[state.scene].color);
  const c2 = hexToRgb(SCENES[state.scene].color2);
  scenesRgb = brand;
  ctx.clearRect(0, 0, FW, FH);
  const t = ts * 0.001;
  const singingNow = isSinging();
  const speed = state.state === 'speaking' ? 2.6 : (singingNow ? 1.7 : (state.state === 'thinking' ? 1.3 : 1));
  for (let i = 0; i < particles.length; i++) {
    const p = particles[i];
    const dt = Math.min(0.05, (ts - fxLast) / 1000 || 0.016);
    p.y -= p.vy * speed * dt * 60 * 0.5;
    p.x += p.vx * speed * dt * 60 * 0.5 + Math.sin(t * p.sp + p.seed) * 0.12;
    if (p.y < -10 || p.x < -20 || p.x > FW + 20) {
      particles[i] = spawnParticle(false);
      particles[i].x = Math.random() * FW;
      continue;
    }
    const tw = 0.55 + 0.45 * Math.sin(t * p.sp * 1.6 + p.seed);
    const alpha = p.a * tw;
    const grad = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.r * 3.2);
    grad.addColorStop(0, 'rgba(' + brand[0] + ',' + brand[1] + ',' + brand[2] + ',' + alpha + ')');
    grad.addColorStop(1, 'rgba(' + c2[0] + ',' + c2[1] + ',' + c2[2] + ',0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.r * 3.2, 0, Math.PI * 2);
    ctx.fill();
  }
  /* v1.9：放歌时台上飘彩带（跟着节拍左右打旋，落到底部渐隐） */
  const cdt = Math.min(0.05, (ts - fxLast) / 1000 || 0.016);
  if (singingNow && confetti.length < 58 && Math.random() < 0.55) confetti.push(spawnConfetti());
  for (let i = confetti.length - 1; i >= 0; i--) {
    const c = confetti[i];
    c.y += c.vy * cdt;
    c.x += c.vx * cdt + Math.sin(t * 2.4 + c.seed) * 26 * cdt;
    c.rot += c.vr * cdt;
    if (c.y > FH + 18) { confetti.splice(i, 1); continue; }
    const fade = clamp((FH + 10 - c.y) / (FH * 0.22), 0, 1);
    ctx.save();
    ctx.translate(c.x, c.y);
    ctx.rotate(c.rot);
    ctx.globalAlpha = 0.82 * fade;
    ctx.fillStyle = c.col;
    ctx.fillRect(-c.w / 2, -c.h / 2, c.w, c.h * (0.55 + 0.45 * Math.abs(Math.cos(c.rot * 1.3))));
    ctx.restore();
  }
  ctx.globalAlpha = 1;
  fxLast = ts;
}

/* ---------------- 时钟 ---------------- */
function tickClock() {
  const d = new Date();
  clockEl.textContent = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  const wd = ['日', '一', '二', '三', '四', '五', '六'][d.getDay()];
  dateEl.textContent = (d.getMonth() + 1) + '月' + d.getDate() + '日 周' + wd;
  checkMemos();     // v1.9：到点的提醒触发播报
}

/* ---------------- 交互绑定 ---------------- */
function bindEvents() {
  composer.addEventListener('submit', (e) => {
    e.preventDefault();
    const text = inputEl.value;
    if (!text.trim()) return;
    inputEl.value = '';
    handleUserText(text);
  });

  quickRow.addEventListener('click', (e) => {
    const chip = e.target.closest('.chip');
    if (!chip || chip.disabled) return;
    /* v2.1：系统伴唱需要在用户点击手势里调 getDisplayMedia，所以单独走一条直达入口 */
    if (chip.dataset.act === 'ext') { toggleExtListen(); return; }
    handleUserText(chip.dataset.say || chip.textContent);
  });

  demoBtn.addEventListener('click', runDemo);

  modeSel.addEventListener('change', () => {
    const mode = modeSel.value;
    PREF.set('mode', mode === 'bridge' ? 'bridge' : 'mock');
    if (mode === 'bridge') {
      bridgeBox.classList.remove('hidden');
      setConn('off', '桥接未连接');
      toast('已切到桥接模式：先启动 bridge/server.py，再点「连接」');
    } else {
      disconnectBridge();
      bridgeBox.classList.add('hidden');
      setConn('', '本地演示模式');
      state.mode = 'mock';
      state.busy = false;
      setBusyUI(false);
      if (state.state !== 'sleeping') setState('idle');
      toast('已切回本地演示模式');
    }
  });

  connectBtn.addEventListener('click', () => {
    state.mode = 'bridge';
    const url = bridgeUrl.value.trim() || 'ws://localhost:8765/ws';
    PREF.set('bridge_url', url);
    connectBridge(url);
  });

  /* 音色 */
  voiceSel.addEventListener('change', () => {
    execTool('cabin.set_voice', { voice: voiceSel.value });
  });
  voiceTryBtn.addEventListener('click', previewVoice);

  /* 音量滑杆 & 播报开关（v1.9：自动记忆） */
  if (voiceVolEl) voiceVolEl.addEventListener('input', () => setVoiceVol(voiceVolEl.value, true));
  if (musicVolEl) musicVolEl.addEventListener('input', () => setMusicVol(musicVolEl.value, true));
  ttsChk.addEventListener('change', () => PREF.set('tts', ttsChk.checked ? 1 : 0));

  /* 换形象弹窗 */
  openAvatarBtn.addEventListener('click', openAvatarModal);
  avatarClose.addEventListener('click', closeAvatarModal);
  avatarCancel.addEventListener('click', closeAvatarModal);
  avatarApply.addEventListener('click', applyPendingAvatar);
  avatarModal.addEventListener('click', (e) => { if (e.target === avatarModal) closeAvatarModal(); });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (!avatarModal.classList.contains('hidden')) closeAvatarModal();
    if (plModal && !plModal.classList.contains('hidden')) closePlaylist();
  });

  /* 照片上传：点击 / 拖拽 / 切抠图 */
  photoFile.addEventListener('change', () => {
    const f = photoFile.files && photoFile.files[0];
    photoFile.value = '';
    handlePhotoFile(f);
  });
  ['dragenter', 'dragover'].forEach((ev) => {
    photoDrop.addEventListener(ev, (e) => { e.preventDefault(); photoDrop.classList.add('drag'); });
  });
  ['dragleave', 'dragend'].forEach((ev) => {
    photoDrop.addEventListener(ev, () => photoDrop.classList.remove('drag'));
  });
  photoDrop.addEventListener('drop', (e) => {
    e.preventDefault();
    photoDrop.classList.remove('drag');
    const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (f) handlePhotoFile(f);
  });
  photoCutout.addEventListener('change', () => { if (pendFile) handlePhotoFile(pendFile); });

  /* 歌单（v2.0）：打开 / 关闭 / 搜索 / 本机选歌 / 页面级拖拽音频 */
  if (plBtn) plBtn.addEventListener('click', openPlaylist);
  if (plModal) {
    plModal.addEventListener('click', (e) => {
      const hitClose = e.target.closest && e.target.closest('[data-pl-close]');
      if (e.target === plModal || hitClose) closePlaylist();
    });
  }
  if (plSearch) {
    plSearch.addEventListener('input', () => {
      state.plQuery = plSearch.value || '';
      refreshPlaylist();
    });
  }
  if (localFile) {
    localFile.addEventListener('change', () => {
      const files = localFile.files ? Array.prototype.slice.call(localFile.files) : [];
      localFile.value = '';
      if (files.length) addLocalFiles(files);
    });
  }
  /* v2.1 本机曲库：扫描 / 添加文件夹 / 系统伴唱 */
  if (diskScanBtn) {
    diskScanBtn.addEventListener('click', () => {
      if (TTS.status !== 'online') {
        toast('先在电脑上运行语音包引擎（双击桌面「全息舱-启动语音引擎」），再点扫描');
        probeTts(true);
        return;
      }
      loadDiskLibrary(true);
    });
  }
  if (diskAddBtn) {
    diskAddBtn.addEventListener('click', () => {
      addDiskRoot(diskRootInput ? diskRootInput.value : '').then((ok) => {
        if (ok && diskRootInput) diskRootInput.value = '';
      });
    });
  }
  if (diskRootInput) {
    diskRootInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); if (diskAddBtn) diskAddBtn.click(); }
    });
  }
  if (extBtn) extBtn.addEventListener('click', () => toggleExtListen());
  /* 拖拽音频文件进页面 = 加入歌单（只接管音频，照片等其它拖放不拦截） */
  const audioExtRe = /\.(mp3|m4a|wav|ogg|oga|flac|aac|opus)$/i;
  const dragHasAudio = (e) => {
    const dt = e.dataTransfer;
    if (!dt) return false;
    const items = dt.items ? Array.prototype.slice.call(dt.items) : [];
    for (const it of items) {
      if (it.kind !== 'file') continue;
      const ty = it.type || '';
      if (/^audio\//i.test(ty) || audioExtRe.test(ty)) return true;
    }
    return false;
  };
  ['dragenter', 'dragover'].forEach((ev) => {
    document.addEventListener(ev, (e) => {
      if (!dragHasAudio(e)) return;
      e.preventDefault();
      document.body.classList.add('drag-audio');
    });
  });
  document.addEventListener('dragleave', (e) => {
    if (!e.relatedTarget) document.body.classList.remove('drag-audio');
  });
  document.addEventListener('dragend', () => document.body.classList.remove('drag-audio'));
  document.addEventListener('drop', (e) => {
    document.body.classList.remove('drag-audio');
    const dt = e.dataTransfer;
    if (!dt) return;
    const files = Array.prototype.slice.call(dt.files || []);
    const audio = files.filter((f) => f && (/^audio\//i.test(f.type || '') || audioExtRe.test(f.name || '')));
    if (!audio.length) return;          // 不是音频：交给各区域自己的拖放（例如照片上传）
    e.preventDefault();
    addLocalFiles(audio);
    openPlaylist();
  });
}

/* ---------------- 初始化 ---------------- */
function buildWave() {
  const n = 30;
  const frag = document.createDocumentFragment();
  for (let i = 0; i < n; i++) {
    const bar = document.createElement('i');
    bar.style.setProperty('--i', String(i));
    frag.appendChild(bar);
  }
  waveEl.appendChild(frag);
}

function init() {
  buildWave();
  buildVoiceOptions();
  buildAvatarGrid();
  initMic();
  bindEvents();
  refreshSysVoices();

  /* 全身 3D 控制器（WebGL 不可用时自动降级为旧版 SVG / CSS 形象） */
  try {
    A3D = (window.HoloAvatar3D && window.HoloAvatar3D.supported)
      ? window.HoloAvatar3D.create(avatar3dCanvas, {})
      : null;
  } catch (e) { console.warn('[3d] init failed', e); A3D = null; }
  if (!A3D || !A3D.ok) {
    A3D = null;
    document.body.classList.add('no-webgl');
    toast('浏览器未启用 WebGL，已降级为平面形象');
  }
  try {
    PV3D = (window.HoloAvatar3D && window.HoloAvatar3D.supported)
      ? window.HoloAvatar3D.create(preview3dCanvas, { preview: true })
      : null;
    if (PV3D) PV3D.setActive(false);
  } catch (e) { PV3D = null; }

  /* 读取上次选过的语音包 / 形象 / 照片 */
  let savedAvatar = 'robot';
  let savedPhoto = null;
  let savedPalette = null;
  try {
    const sv = localStorage.getItem('holo_voice');
    if (sv && VOICES[sv]) state.voice = sv;
    const sa = localStorage.getItem('holo_avatar');
    if (sa && AVATARS[sa] && sa !== 'photo') savedAvatar = sa;
    if (sa === 'photo') savedPhoto = localStorage.getItem('holo_photo');
    const sp = localStorage.getItem('holo_photo_palette');
    if (sp) savedPalette = JSON.parse(sp);
  } catch (e) { /* ignore */ }
  state.voice = state.voice || 'xiaozhi';
  applyVoice(state.voice, true);
  applyAvatar(savedAvatar, true);

  /* v1.9：恢复上次的场景 / 亮度 / 播报开关 / 音量 / 接入方式 / 提醒（全部来自本机存储） */
  const savedScene = PREF.get('scene', 'aurora');
  setScene(SCENES[savedScene] ? savedScene : 'aurora', true);
  setBrightness(PREF.num('brightness', 100, 20, 100), true);
  if (PREF.get('tts', '1') === '0') ttsChk.checked = false;
  setVoiceVol(PREF.num('voice_vol', 100, 0, 100), true);
  setMusicVol(PREF.num('music_vol', 50, 0, 100), true);
  loadLibrary();          // v2.0：加载内置曲库（线上读 tracks/tracks.json，失败 / file:// 用内嵌副本）
  renderDiskNote();       // v2.1：本机曲库提示语（扫描在首次打开歌单 / 探测到引擎后按需进行）
  loadMemos();
  if (PREF.get('mode', 'mock') === 'bridge') {
    modeSel.value = 'bridge';
    bridgeBox.classList.remove('hidden');
    bridgeUrl.value = PREF.get('bridge_url', bridgeUrl.value) || bridgeUrl.value;
    setConn('off', '桥接未连接');
  }
  setEmotion('neutral');
  setState('idle');
  renderVoiceStatus();
  probeTts(true);
  setInterval(() => { if (TTS.status !== 'online' && TTS.status !== 'probing' && !state.busy) probeTts(true); }, 6000);
  tickClock();
  setInterval(tickClock, 1000);
  setInterval(musicTick, 100);
  resizeFx();
  if ('ResizeObserver' in window) new ResizeObserver(resizeFx).observe(stage);
  window.addEventListener('resize', resizeFx);
  requestAnimationFrame(drawFx);
  requestAnimationFrame(animTick);

  if (savedPhoto) {
    loadSavedPhoto(savedPhoto).then((raw) => {
      if (!raw) return;
      photoRaw = raw;
      photoPalette = savedPalette || extractPalette(raw);
      applyAvatar('photo', true);
      toast('已恢复上次的照片形象（全身 3D）');
    });
  }

  addMsg('ai', flavorReply(localizeReply('嗨，我是小智，现在住进了全息舱里。可以陪你聊天、放歌、切换舱内光影；右侧能换 15 个真实语音包（普通话 7 款 + 东北 / 陕西 / 川渝 / 粤语 / 台湾腔 8 款方言）和全身 3D 形象——点「试听」听听我的声音，或者上传一张照片，我会提取发色衣色，变成会说话、会唱歌、会跳舞的全身 3D 人形。想听歌就点舞台右下角的「歌单」：内置 21 首 CC 授权流行曲目，也能自动扫描本机音乐或从本机选歌；想跟着音乐软件里的歌一起动，就点「系统伴唱」。', state.voice), state.voice, 'happy'), 'happy');

  window.HoloCabin = {
    state, handleUserText, execTool, setScene, setEmotion, setBrightness, startTrack,
    applyVoice, applyAvatar, openAvatarModal, closeAvatarModal, handlePhotoFile,
    VOICES, AVATARS, previewVoice, probeTts, playVoicePack, packOf, stopVoicePlayback,
    extractPalette, syncPreview3D, TTS, localizeReply, flavorReply, splitSpeech, fetchTts,
    musicNow, singEnvelope, buildLyricSchedule, LYRIC_SCHED, VOWEL_TABLE, isSinging,
    /* v1.9 新增（自检 / 调试） */
    MUSIC, MUSIC_SONGS, LYRIC_BEAT, setVoiceVol, setMusicVol, parseRemindAt, fireMemo,
    prevTrack, pauseMusic, resumeMusic, stopMusic, nextTrack, loadFav, checkMemos,
    /* v2.0 新增（歌单 / 曲库 / 本机选歌 / 播放器，自检用） */
    TRACKS, PLAYER, loadLibrary, openPlaylist, closePlaylist, refreshPlaylist, addLocalFiles, removeLocalTrack,
    isAudioTrack, trackSubtitle, trackDuration, fmtTime, findTrackByText, pickSongPool, favTrackIndex,
    /* v2.1 新增（本机曲库 / 系统伴唱，自检用） */
    EXT, startExtListen, stopExtListen, attachExtStream, loadDiskLibrary, applyDiskLibrary, addDiskRoot, maybeLoadDisk,
    PL_TAG_DISK, get DISK_INFO() { return DISK_INFO; },
    get LIB_LOADED() { return LIB_LOADED; }, get LIB_FROM_NET() { return LIB_FROM_NET; },
    getMemos: function () { return MEMOS.slice(); },
    get A3D() { return A3D; }, get PV3D() { return PV3D; },
  };
  window.HoloCabinReady = true;

  /* v1.9 PWA：注册 Service Worker（仅 http / https；file:// 双击打开时跳过） */
  if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
    window.addEventListener('load', () => {
      try { navigator.serviceWorker.register('./sw.js').catch(() => { /* 离线缓存注册失败不影响使用 */ }); } catch (e) { /* ignore */ }
    });
  }
}

init();
})();
