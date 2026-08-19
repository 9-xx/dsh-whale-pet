const body = document.body;
const whale = document.getElementById('whale');
const bubble = document.getElementById('bubble');
const splash = document.getElementById('splash');

const BUBBLE_TEXT = {
  thinking: '?',
  waiting: '···',
};

// 四张图：睁眼版（默认，大部分状态用它）、闭眼版（睡觉专用）、
// 喷水版（完成任务 / 太久没响应时，短暂切过去再切回来）、
// 拍鳍版（敲代码中，跟睁眼版来回快切，做出"拍动"的效果）
const WHALE_IMG = {
  open: 'assets/whale-open.png',
  sleep: 'assets/whale-sleep.png',
  spout: 'assets/whale-spout.png',
  flap: 'assets/whale-flap.png',
};

// working 状态下，睁眼版/拍鳍版来回切换的间隔（毫秒）——数字越小拍得越快
const FLAP_INTERVAL_MS = 260;

let spoutRevertTimer = null;
let flapTimer = null;

// 给一个元素重新播放一次 CSS 动画：先摘掉类名，强制重排，再加回去
function replay(el, className, duration) {
  el.classList.remove(className);
  void el.offsetWidth; // 强制浏览器重新计算布局，这样同一个动画才能被"重新触发"
  el.classList.add(className);
  setTimeout(() => el.classList.remove(className), duration);
}

function playSplash(duration = 600) {
  replay(splash, 'play', duration);
}

// 光标碰到鲸鱼身上，让它开心地弹一下——纯粹的互动反馈，不碰
// body.dataset.state，不会打断当前正在进行的状态动画（比如 working
// 拍鳍照样继续拍）。
//
// 这个触发逻辑放在下面那套"轮询鼠标位置"的代码里一起判断（搜索
// wasOnWhale），而不是用网页自带的 mouseenter 事件——试过 mouseenter，
// 不够可靠：整个窗口开着 -webkit-app-region: drag 用来支持拖动，鼠标一
// 进来是先经过"穿透"状态再被我们的轮询发现切回"拦截"状态，这个切换
// 中间如果鼠标没有再动一下，浏览器不一定会补发一个 mouseenter 事件，
// 直接在轮询里判断"这一次和上一次相比，是不是刚从没碰到变成碰到"就没
// 有这个问题
function playHappyReaction() {
  replay(whale, 'happy-bounce', 600);
}

// 短暂切换成"喷水版"图片，过一会儿自动切回正常的睁眼版
// （sleeping 状态之外的所有状态，闲下来之后默认都是睁眼版）
function flashSpoutImage(duration) {
  if (spoutRevertTimer) clearTimeout(spoutRevertTimer);
  whale.src = WHALE_IMG.spout;
  spoutRevertTimer = setTimeout(() => {
    spoutRevertTimer = null;
    // 这段时间里状态可能已经变成别的了（比如已经睡着了），
    // 只有还是"正常状态"的时候才切回睁眼版，避免跟别的状态打架
    if (body.dataset.state !== 'sleeping') whale.src = WHALE_IMG.open;
  }, duration);
}

function startFlapping() {
  stopFlapping();
  let showingFlap = false;
  flapTimer = setInterval(() => {
    showingFlap = !showingFlap;
    whale.src = showingFlap ? WHALE_IMG.flap : WHALE_IMG.open;
  }, FLAP_INTERVAL_MS);
}

function stopFlapping() {
  if (flapTimer) { clearInterval(flapTimer); flapTimer = null; }
}

function setState(state) {
  body.dataset.state = state;
  bubble.textContent = BUBBLE_TEXT[state] || '';

  // working 状态用"拍鳍"循环单独控制换图，其他状态离开 working 时要停掉
  if (state === 'working') {
    startFlapping();
  } else {
    stopFlapping();
  }

  // 睡觉用闭眼图，其他状态默认用睁眼图（除非上面拍鳍、或者下面被喷水图临时顶替）
  if (state === 'sleeping') {
    if (spoutRevertTimer) { clearTimeout(spoutRevertTimer); spoutRevertTimer = null; }
    whale.src = WHALE_IMG.sleep;
  } else if (state !== 'attention' && state !== 'done' && state !== 'working') {
    // attention / done / working 各自会去处理换图，这里不用管
    if (!spoutRevertTimer) whale.src = WHALE_IMG.open;
  }

  if (state === 'attention') {
    // 高高跃起 + 落水时拍水 + 喷水，营造"看这里！"的效果
    replay(whale, 'jump', 1000);
    setTimeout(() => playSplash(), 780);       // 落地时机大致对上跳跃动画的落地点
    setTimeout(() => flashSpoutImage(500), 780); // 落地那一刻换成喷水的表情，之后自动切回来
  }

  if (state === 'done') {
    // 完成任务：开心地弹一下 + 喷一下水
    replay(whale, 'done-bounce', 700);
    flashSpoutImage(900);
  }
}

// ============================================================
// 智能点击穿透：鼠标真正落在鲸鱼身体的不透明像素上才拦住点击（可以拖动），
// 其他地方（包括鲸鱼周围一圈透明空白）都自动穿透到下面的软件。
//
// 做法：拿一个看不见的画布，把当前显示的这张图"读"进内存（读出每个
// 像素的透明度），鼠标一动就去查一下鼠标那个点在图上是不是透明的。
// ============================================================
const hitCanvas = document.createElement('canvas');
const hitCtx = hitCanvas.getContext('2d', { willReadFrequently: true });
const alphaCache = {}; // 图片路径 -> { width, height, data }（data 是每个像素的 RGBA 数值）

function preloadAlpha(src) {
  if (alphaCache[src]) return;
  const img = new Image();
  img.onload = () => {
    hitCanvas.width = img.naturalWidth;
    hitCanvas.height = img.naturalHeight;
    hitCtx.clearRect(0, 0, hitCanvas.width, hitCanvas.height);
    hitCtx.drawImage(img, 0, 0);
    alphaCache[src] = {
      width: img.naturalWidth,
      height: img.naturalHeight,
      data: hitCtx.getImageData(0, 0, hitCanvas.width, hitCanvas.height).data,
    };
  };
  img.src = src;
}

// 提前把四张图都读一遍，避免第一次切到某张图的时候数据还没准备好
Object.values(WHALE_IMG).forEach(preloadAlpha);

let lastIgnore = null; // 记录上一次的判断结果，只有变化了才通知主进程，不用每次都发消息
let wasOnWhale = false; // 记录上一次是不是碰到鲸鱼身上，用来判断"刚碰到"这个瞬间

function isPointOnWhale(clientX, clientY) {
  const info = alphaCache[whale.getAttribute('src')];
  if (!info) return false; // 图片数据还没读完，先当作没碰到，穿透

  const rect = whale.getBoundingClientRect();
  if (clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom) {
    return false;
  }

  // 把鼠标位置换算成图片原始像素坐标
  // （鲸鱼做动画时可能带一点点旋转，这里按没旋转近似处理，
  //  误差很小、只在鲸鱼轮廓边缘一两像素的地方才会有感觉，可以接受）
  const relX = (clientX - rect.left) / rect.width;
  const relY = (clientY - rect.top) / rect.height;
  const px = Math.floor(relX * info.width);
  const py = Math.floor(relY * info.height);
  if (px < 0 || px >= info.width || py < 0 || py >= info.height) return false;

  const alphaIndex = (py * info.width + px) * 4 + 3; // 每个像素 4 个数值(R,G,B,A)，取最后一个透明度
  return info.data[alphaIndex] > 15; // 留一点余量，接近全透明的边缘像素也当作"没碰到"
}

// 主动轮询鼠标位置，而不是被动等 mousemove 事件——macOS 上窗口处于
// 穿透状态时，mousemove 的转发（forward: true）不总是稳定生效，被动
// 监听会导致"鼠标明明移到鲸鱼身上了，但判断逻辑一直没被触发"
const POINTER_POLL_MS = 40;

async function pollPointer() {
  if (!window.dshPet) return;
  try {
    const { cursor, bounds } = await window.dshPet.getPointerInfo();
    if (bounds) {
      // 把"鼠标在整个屏幕上的坐标"换算成"鼠标在这个窗口里的坐标"，
      // 这样才能跟 getBoundingClientRect() 算出来的坐标系对上
      const localX = cursor.x - bounds.x;
      const localY = cursor.y - bounds.y;
      const onWhale = isPointOnWhale(localX, localY);

      // 刚从"没碰到"变成"碰到"的这一瞬间，触发一次开心反应
      if (onWhale && !wasOnWhale) {
        playHappyReaction();
      }
      wasOnWhale = onWhale;

      const shouldIgnore = !onWhale; // 碰到鲸鱼身体：拦住点击（能拖动）；没碰到：穿透
      if (shouldIgnore !== lastIgnore) {
        lastIgnore = shouldIgnore;
        window.dshPet.setClickThrough(shouldIgnore);
      }
    }
  } catch (err) {
    // 忽略偶尔的查询失败，下一轮再试
  }
  setTimeout(pollPointer, POINTER_POLL_MS);
}
pollPointer();

if (window.dshPet) {
  window.dshPet.onSetState((state) => {
    console.log('[快捷键] 收到状态:', state); // 按快捷键后这里应该会打印，打不出来说明快捷键没注册成功
    setState(state);
  });
  window.dshPet.onClickThroughChanged((forceCapture) => {
    document.title = forceCapture ? '手动强制模式: 开（整个窗口都能点）' : '智能点击穿透: 交还自动判断';
  });
}

// 初始状态
setState('idle');
