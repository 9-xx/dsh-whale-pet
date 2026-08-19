const { app, BrowserWindow, globalShortcut, ipcMain, screen } = require('electron');
const path = require('path');
const WebSocket = require('ws');
const { findPetWindow } = require('./harass');

let win;
let manualCaptureOverride = false; // 手动强制模式（Ctrl+Alt+0）：打开时忽略智能判断，整个窗口都能点/拖
let homeX, homeY; // 鲸鱼"家"的位置（屏幕右下角），骚扰完要飞回这里
let isHarassing = false; // 正在骚扰的时候先别让别的逻辑抢着挪窗口
let currentPetState = 'idle'; // DSH 当前真实报告的状态，用来判断"是不是真的闲着"
let harassIdleTimer = null; // "已经闲了多久"这个计时器
let doneFollowupTimer = null; // "刚做完任务，等 1 分钟"这个独立计时器

// DSH 插件（dsh-pet-bridge）广播状态用的地址
const BRIDGE_URL = 'ws://127.0.0.1:8787';
const RECONNECT_DELAY_MS = 3000;

// 只有鲸鱼处于这几种"真的没事干"的状态时才会去骚扰别的桌宠，
// 一旦 DSH 又开始跑任务（working/thinking），计时会自动取消。
// 注意 attention 也算在内——它本身就是 pet-bridge 因为"闲置太久"才广播
// 出来的一次性提醒动画，不代表真的在干活，漏掉它会导致骚扰计时器
// 在这个状态期间被误判成"不闲了"而白白跳过一次判断。
const IDLE_LIKE_STATES = new Set(['waiting', 'sleeping', 'attention']);
// 进入待机状态之后，要等满这么久才骚扰一次（5~10 分钟随机，避免太规律）
const HARASS_INTERVAL_MIN_MS = 5 * 60 * 1000;
const HARASS_INTERVAL_MAX_MS = 10 * 60 * 1000;
// 刚做完一个任务（广播 done 那一刻）之后，额外等这么久单独骚扰一次，
// 跟上面那个"待机 5~10 分钟"的长计时器互不影响、各算各的
const DONE_FOLLOWUP_DELAY_MS = 60 * 1000;
// 贴过去之后停留多久再飞回家
const HARASS_HOLD_MS = 3_000;

// 状态列表，跟快捷键 Ctrl+Alt+数字 一一对应，方便手动测试
const STATES = [
  'idle',      // Ctrl+Alt+1  待机
  'working',   // Ctrl+Alt+2  敲代码中
  'thinking',  // Ctrl+Alt+3  思考(歪头冒问号)
  'attention', // Ctrl+Alt+4  太久没响应 -> 高高跃起+拍水+喷水
  'waiting',   // Ctrl+Alt+5  等待输入
  'done',      // Ctrl+Alt+6  完成 -> 开心喷一下水
  'sleeping',  // Ctrl+Alt+7  睡眠
];

function createWindow() {
  const { width: sw, height: sh } = screen.getPrimaryDisplay().workAreaSize;
  const winW = 220;
  const winH = 280;
  homeX = sw - winW - 40;
  homeY = sh - winH - 40;

  win = new BrowserWindow({
    width: winW,
    height: winH,
    x: homeX,
    y: homeY,
    transparent: true,       // 透明背景，只看得到鲸鱼本身
    frame: false,            // 不要窗口边框和标题栏
    alwaysOnTop: true,       // 永远显示在最上层，切到别的软件也不会被挡住
    resizable: false,
    skipTaskbar: true,       // 不在任务栏/Dock 显示图标，看起来更像个"挂件"而不是软件
    hasShadow: false,
    focusable: false,        // 整个窗口永远不会被系统赋予焦点
    // macOS 上把窗口类型指定为 panel——这是系统原生给"浮动面板/工具条"
    // 用的窗口类型，设计上就是不抢焦点的，比单纯设 focusable:false 更彻底
    // （普通 BrowserWindow 哪怕设了 focusable:false，macOS 底层有时候还是
    // 会当成正常窗口处理，导致抢焦点的问题时好时坏）
    ...(process.platform === 'darwin' ? { type: 'panel' } : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
    },
  });

  // macOS 上把窗口层级抬得更高一点，避免被某些全屏应用盖住
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });

  win.loadFile('index.html');

  // 默认整体穿透，renderer.js 会根据鼠标是不是碰到鲸鱼身体的不透明像素，
  // 实时切换回"拦住点击"——见下面的 'set-click-through' IPC 监听
  win.setIgnoreMouseEvents(true, { forward: true });

  // 调试用：自动打开开发者工具面板，方便看 renderer.js 里 console.log 打的日志
  // 等一切正常之后，把这一行删掉就行
  win.webContents.openDevTools({ mode: 'detach' });

  registerShortcuts();
  connectToBridge();
  updateHarassSchedule(); // 根据当前状态（一开始是 idle）决定要不要开始计时
}

// ============================================================
// "骚扰"逻辑：只有鲸鱼处于 waiting/sleeping 这种真的没事干的状态时，
// 才会开始计时；计满 5 分钟就找一次别的桌宠在哪，凑过去贴脸/遮挡，
// 顺便蹭一个夸张动作（复用 attention 那个跳起来的动画），停留一会儿
// 之后飞回自己家。只要 DSH 又开始跑任务（状态变成非 waiting/sleeping），
// 计时会立刻取消，等下次再闲下来重新从 0 开始计。
//
// sendState() 是所有"真实状态变化"（DSH 广播过来的、或者手动快捷键
// 切换的）统一入口，会顺便维护这个计时器；骚扰动作本身触发的
// "attention" 跳跃动画不算真实状态变化，所以走的是另一条不经过
// sendState() 的路径，不会打乱计时。
// ============================================================
function sendState(state) {
  currentPetState = state;
  if (win) win.webContents.send('set-state', state);
  updateHarassSchedule();

  if (state === 'done') {
    // 刚做完一个任务，1 分钟后单独看一眼："这时候还闲着吗？闲着就骚扰一次"
    // 跟上面那个"待机 5~10 分钟"的长计时器各算各的，互不影响
    if (doneFollowupTimer) clearTimeout(doneFollowupTimer);
    doneFollowupTimer = setTimeout(() => {
      doneFollowupTimer = null;
      if (IDLE_LIKE_STATES.has(currentPetState)) {
        console.log('[harass] 完成任务 1 分钟后仍然闲着，触发一次');
        attemptHarass();
      }
    }, DONE_FOLLOWUP_DELAY_MS);
  } else if (!IDLE_LIKE_STATES.has(state) && doneFollowupTimer) {
    // 又开始干活了（不是 done 也不是待机），说明"刚做完"这个语境已经过期，
    // 把这个一次性计时器取消掉，免得等下真到点了触发一个莫名其妙的骚扰
    clearTimeout(doneFollowupTimer);
    doneFollowupTimer = null;
  }
}

function updateHarassSchedule() {
  const shouldBeCounting = IDLE_LIKE_STATES.has(currentPetState);

  if (shouldBeCounting && !harassIdleTimer) {
    const delay =
      HARASS_INTERVAL_MIN_MS +
      Math.random() * (HARASS_INTERVAL_MAX_MS - HARASS_INTERVAL_MIN_MS);
    harassIdleTimer = setTimeout(onHarassTimerFired, delay);
  } else if (!shouldBeCounting && harassIdleTimer) {
    clearTimeout(harassIdleTimer);
    harassIdleTimer = null;
  }
}

function onHarassTimerFired() {
  harassIdleTimer = null;
  if (IDLE_LIKE_STATES.has(currentPetState)) {
    attemptHarass();
  }
  updateHarassSchedule(); // 还闲着的话，接着排下一轮 5 分钟计时
}

// ============================================================
// "扔屎"特效：造一个只显示一个 emoji、没有边框的小透明窗口，
// 精准出现在目标桌宠头顶，播放一个"掉下来"的小动画，
// 停几秒后自己关掉——跟鲸鱼本体是完全独立的两个窗口
// ============================================================
const POOP_SIZE = 64;
const POOP_LIFETIME_MS = 2600;

function spawnPoopOnTarget(bounds) {
  const x = Math.round(bounds.x + bounds.width / 2 - POOP_SIZE / 2);
  // 现在目标尺寸已经能准确抓到了（不再是之前误判的那个抖动很厉害的小
  // 元素），加大重叠量，让 emoji 更明显地"压"在头顶上，而不是悬空一截。
  // emoji 字体本身上下会带一些看不见的留白，贴底对齐也不会完全没有
  // 空隙，所以这里故意让窗口往目标里面多探进去一些
  const y = Math.round(bounds.y + 40);
  console.log('[harass] 扔屎位置计算：目标 bounds=', bounds, '-> 窗口坐标=', { x, y }); // 调试用，方便校准偏移量

  const poopWin = new BrowserWindow({
    width: POOP_SIZE,
    height: POOP_SIZE,
    x: Math.max(0, x),
    y: Math.max(0, y),
    transparent: true,
    frame: false,
    alwaysOnTop: true,
    resizable: false,
    skipTaskbar: true,
    hasShadow: false,
    focusable: false, // 不抢焦点，不影响你正在用的别的窗口
    ...(process.platform === 'darwin' ? { type: 'panel' } : {}),
  });

  poopWin.setIgnoreMouseEvents(true); // 点击穿透，纯视觉效果，不挡你操作下面的东西
  poopWin.setAlwaysOnTop(true, 'screen-saver');

  const html = `
    <html><body style="margin:0;overflow:hidden;background:transparent;
      display:flex;align-items:flex-end;justify-content:center;height:100vh;">
      <div style="font-size:40px;animation:poopDrop 0.5s cubic-bezier(.34,1.6,.64,1),
        poopFade 0.5s ease-in 2.1s forwards;">💩</div>
      <style>
        @keyframes poopDrop {
          0%   { transform: translateY(-40px) scale(0.5); opacity: 0; }
          70%  { transform: translateY(4px) scale(1.15); opacity: 1; }
          100% { transform: translateY(0) scale(1); opacity: 1; }
        }
        @keyframes poopFade {
          to { opacity: 0; transform: translateY(6px) scale(0.9); }
        }
      </style>
    </body></html>
  `;
  poopWin.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));

  setTimeout(() => {
    if (!poopWin.isDestroyed()) poopWin.close();
  }, POOP_LIFETIME_MS);
}

// 真正去找目标、飞过去的动作本体。手动快捷键（Ctrl+Alt+H）直接调这个，
// 忽略"是不是在待机"的限制，方便测试不用干等 5 分钟。
function attemptHarass() {
  if (isHarassing) return; // 上一轮还没飞回家，先不要叠加

  const target = findPetWindow();
  if (!target) {
    console.log('[harass] 这轮没找到可以骚扰的桌宠，跳过');
    return;
  }

  isHarassing = true;
  const { bounds } = target;
  console.log('[harass] 找到目标，凑过去:', target.title, bounds);

  // 记住这次出发前实际所在的位置——不一定是默认的"家"，你可能已经把
  // 它拖到了别的地方，骚扰完应该飞回你放它的那个位置，不是每次都
  // 回到右下角固定的出生点
  const [returnX, returnY] = win.getPosition();

  // 骚扰飞行期间强制一直穿透，不受"智能点击穿透"判断影响——
  // 不然鲸鱼飞过屏幕的路径如果刚好经过你鼠标当前的位置，会被误判成
  // "鼠标碰到鲸鱼了"，把点击拦下来，打断你正在做的事
  win.setIgnoreMouseEvents(true, { forward: true });

  // 贴到目标旁边——用目标的真实宽高（现在能拿到准确尺寸了）算贴近的位置，
  // 而不是用固定数字（之前那两个固定偏移是照着误判出来的小尺寸调的，
  // 换成真实的大尺寸目标后明显显得太远）
  const targetX = Math.max(0, Math.round(bounds.x - 70));
  const targetY = Math.max(0, Math.round(bounds.y + bounds.height * 0.3 - 190));

  win.setPosition(targetX, targetY, true); // 第三个参数 true = 带一点动画效果地移动过去
  win.webContents.send('set-state', 'attention'); // 蹭一个夸张动作，不走 sendState()，不影响待机计时
  spawnPoopOnTarget(bounds); // 顺便在对方头上扔一坨

  setTimeout(() => {
    win.setPosition(returnX, returnY, true); // 飞回出发前的位置（不是固定的家）
    isHarassing = false; // 回去之后，交还给"智能点击穿透"接管
  }, HARASS_HOLD_MS);
}

// 连接 DSH 插件那边的 WebSocket，把收到的状态转发给页面
// 连不上（比如 DSH 还没启动、插件还没装好）也没关系，会每隔几秒自动重试，
// 这段时间你照样可以用窗口左上角的按钮或者快捷键手动测试
function connectToBridge() {
  const ws = new WebSocket(BRIDGE_URL);

  ws.on('open', () => {
    console.log('[bridge] 已连接到 DSH 插件:', BRIDGE_URL);
  });

  ws.on('message', (raw) => {
    try {
      const { state } = JSON.parse(raw.toString());
      if (state) sendState(state);
    } catch (err) {
      console.warn('[bridge] 收到了解析不了的消息:', raw.toString());
    }
  });

  ws.on('close', () => {
    console.log('[bridge] 连接断开，' + RECONNECT_DELAY_MS / 1000 + ' 秒后重试...');
    setTimeout(connectToBridge, RECONNECT_DELAY_MS);
  });

  ws.on('error', () => {
    // 连接失败会紧接着触发 close，重试逻辑写在那边就够了，这里不用重复处理
  });
}

function registerShortcuts() {
  STATES.forEach((state, i) => {
    const key = `CommandOrControl+Alt+${i + 1}`;
    const ok = globalShortcut.register(key, () => {
      sendState(state);
    });
    if (!ok) {
      console.warn(`快捷键 ${key} 注册失败，可能被系统或其他软件占用了`);
    }
  });

  // 智能点击穿透用：renderer.js 会定时主动来问"鼠标现在在屏幕哪、
  // 窗口现在在屏幕哪"，自己算一下鼠标是不是落在鲸鱼身上。
  // 用主动轮询而不是被动等 mousemove 事件，是因为 macOS 上有个已知限制：
  // 窗口处于穿透状态时，mousemove 转发（forward: true）不总是稳定生效，
  // 被动等事件的话，鼠标移到鲸鱼身上这件事有时候根本不会被感知到。
  ipcMain.handle('get-pointer-info', () => {
    const cursor = screen.getCursorScreenPoint();
    const bounds = win ? win.getBounds() : null;
    return { cursor, bounds };
  });

  // 智能点击穿透：renderer.js 会实时检测鼠标是不是真的在鲸鱼身体的
  // 不透明像素上，是就设 ignore=false（拦住点击、能拖动），
  // 不是（包括周围一圈透明区域）就设 ignore=true（穿透到下面的软件）。
  // forward: true 很关键——即使当前是穿透状态，鼠标移动事件也还是会
  // 送过来，不然没法知道"什么时候鼠标又移回鲸鱼身上了"
  ipcMain.on('set-click-through', (_evt, ignore) => {
    if (!win || manualCaptureOverride || isHarassing) return; // 手动强制模式、或者正在骚扰飞行时，不受这个自动判断干扰
    win.setIgnoreMouseEvents(ignore, { forward: true });
  });

  // Ctrl+Alt+0 切换"手动强制模式"：打开后不管鼠标在哪都不穿透（方便你在
  // 智能判断失灵、或者想把整个窗口都能拖动的时候，临时切回老行为）
  globalShortcut.register('CommandOrControl+Alt+0', () => {
    manualCaptureOverride = !manualCaptureOverride;
    win.setIgnoreMouseEvents(!manualCaptureOverride, { forward: true });
    win.webContents.send('click-through-changed', manualCaptureOverride);
    console.log('[click-through] 手动强制模式:', manualCaptureOverride ? '开（整个窗口都能点/拖）' : '关（交回智能判断）');
  });

  // Ctrl+Alt+H 立刻手动触发一次骚扰，忽略"是不是在待机"的限制，测试用
  globalShortcut.register('CommandOrControl+Alt+H', () => {
    console.log('[harass] 手动触发一次（忽略待机限制）');
    attemptHarass();
  });

  // Ctrl+Alt+Q 退出，方便测试时快速关掉
  globalShortcut.register('CommandOrControl+Alt+Q', () => {
    app.quit();
  });
}

app.whenReady().then(createWindow);

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
});
