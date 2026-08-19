import type { Context } from '@deepseek-ai/cordis'
import { WebSocketServer, type WebSocket } from 'ws'

// Cordis 插件的名字，日志/调试的时候会用到
export const name = 'pet-bridge'

// 桌宠这边认识的 7 种状态，要跟 desktop-pet 项目里 renderer.js 的状态名对齐
type PetState = 'idle' | 'working' | 'thinking' | 'attention' | 'waiting' | 'done' | 'sleeping'

// DSH 真实只有这两种 status，剩下 5 种桌宠状态都是我们自己拿时间线索拼出来的
type AgentStatus = 'idle' | 'running'

// 进入 waiting 状态超过这么久还没变化，就跳一下吸引注意
const ATTENTION_TIMEOUT_MS = 20_000
// 再往后这么久还是没动静，就彻底睡着（避免一直"跳来跳去"太吵）
const SLEEP_TIMEOUT_MS = 120_000
// 任务做完之后，done 这个"开心一下"的动作播多久就自动回到 waiting 待机
const DONE_HOLD_MS = 1_500

export function apply(ctx: Context) {
  // 起一个本地 WebSocket 服务，鲸鱼那边的 Electron 程序会连过来听
  const wss = new WebSocketServer({ port: 8787 })
  const clients = new Set<WebSocket>()

  wss.on('connection', (socket) => {
    clients.add(socket)
    console.log('[pet-bridge] 桌宠窗口已连接，当前连接数:', clients.size)
    socket.on('close', () => {
      clients.delete(socket)
      console.log('[pet-bridge] 桌宠窗口断开，当前连接数:', clients.size)
    })
  })

  function broadcast(state: PetState) {
    console.log('[pet-bridge] 广播状态:', state, '当前连接数:', clients.size) // 调试用
    const payload = JSON.stringify({ state })
    for (const socket of clients) socket.send(payload)
  }

  let attentionTimer: ReturnType<typeof setTimeout> | null = null
  let sleepTimer: ReturnType<typeof setTimeout> | null = null
  let lastStatus: AgentStatus | null = null

  function clearIdleTimers() {
    if (attentionTimer) clearTimeout(attentionTimer)
    if (sleepTimer) clearTimeout(sleepTimer)
    attentionTimer = null
    sleepTimer = null
  }

  // 进入"没在干活"的状态之后，安排好"太久没理它就跳一下"和"再久一点就睡着"这两个计时器
  function armIdleTimers() {
    clearIdleTimers()
    attentionTimer = setTimeout(() => {
      broadcast('attention')
    }, ATTENTION_TIMEOUT_MS)
    sleepTimer = setTimeout(() => {
      broadcast('sleeping')
    }, SLEEP_TIMEOUT_MS)
  }

  // ============================================================
  // 真实事件：agent/status，payload 是 { agent, status }
  // status 只有 'idle' | 'running' 两种取值（DSH 自己确认过的）
  //
  // 映射思路：
  // - running          -> working（敲代码中）
  // - running → idle    -> 先播一下 done（开心喷水/庆祝一下），过 DONE_HOLD_MS 秒
  //                        之后自然回落到 waiting（等待输入的待机状态）
  // - idle 持续太久     -> attention（跳起来提醒你），再持续更久就 sleeping（睡着）
  // - agent/error       -> 直接 attention，把你叫回来看看出了什么问题
  //
  // thinking（歪头冒问号）单独在下面用"正在等审批 / 正在等你回答问题"
  // 这两件事来触发，见下面 session/event 那一段。
  // ============================================================
  ctx.on('agent/status' as any, (payload: { status: AgentStatus }) => {
    const status = payload?.status
    console.log('[pet-bridge] 收到 agent/status:', status) // 调试用，确认之后可以删掉这行
    if (status === lastStatus) return // 运行时不变量本身也会挡掉重复上报，这里是双保险
    const previousStatus = lastStatus
    lastStatus = status

    if (status === 'running') {
      clearIdleTimers()
      broadcast('working')
      return
    }

    // status === 'idle'
    if (previousStatus === 'running') {
      // 刚从"在干活"变成"没在干活"，说明一个任务/一轮响应刚结束
      broadcast('done')
      setTimeout(() => {
        broadcast('waiting')
        armIdleTimers()
      }, DONE_HOLD_MS)
    } else {
      // 开机时的第一个状态就是 idle，没有"刚做完事"这个前提，直接进入待机
      broadcast('waiting')
      armIdleTimers()
    }
  }, { global: true } as any) // global: true 绕开 scope 过滤，不管插件挂在哪里都能收到所有 agent 的事件

  // 出错了，跳起来提醒你，比等它自己慢慢超时提醒更及时
  ctx.on('agent/error' as any, () => {
    console.log('[pet-bridge] 收到 agent/error') // 调试用
    clearIdleTimers()
    broadcast('attention')
  }, { global: true } as any)

  // ============================================================
  // thinking（歪头冒问号）：在"正在等你批准某个操作"或者
  // "agent 反问了你一个问题，正在等你回答"这两种情况下点亮。
  //
  // 这里特意只订阅 session/event 里的"事实记录"型事件（approval/asked、
  // approval/decided、tool/call、tool/result）——这些只是把已经发生的事
  // 广播出来，不需要我们做任何决定。DSH 那边提醒过，还有一类
  // "waterfall" 事件（比如 approval/request、tools/pre-execute）是真正
  // 用来做审批决策的，插一个监听器进去必须记得调用 next() 放行，不然会
  // 卡住真实的审批/工具执行流程——所以这里绕开那些，只用安全的这组。
  //
  // pendingApprovals / pendingQuestions 记录"当前还没结束的等待"，
  // 只要有一个不空，就一直显示 thinking；全部清空了，才恢复回 working。
  //
  // ⚠️ tool/call、tool/result 通过 session/event 广播时具体长什么样，
  // DSH 的回答里没有给出精确字段（只给了 tools/pre-execute 那个不同管
  // 道的 ToolExecution 形状）。下面用的字段名（event.name、event.callId）
  // 是按最相似的命名习惯猜的，如果 thinking 一直没反应，看下面的调试
  // 打印，把 event 的真实内容发我，照实际字段改一下就行。
  // ============================================================
  const pendingApprovals = new Set<string>()
  const pendingQuestions = new Set<string>()

  function enterThinking() {
    broadcast('thinking')
  }

  function exitThinkingIfNoPending() {
    if (pendingApprovals.size > 0 || pendingQuestions.size > 0) return
    // 等待结束了，回到 agent/status 上一次告诉我们的状态
    // （审批/提问期间 agent 其实一直是 running，所以正常情况下会回到 working；
    //  idle 的话就不用管，waiting/sleeping 的计时器本来就还在跑）
    if (lastStatus === 'running') broadcast('working')
  }

  ctx.on('session/event' as any, (_session: any, event: any) => {
    if (!event?.type) return
    console.log('[pet-bridge] session/event:', event.type, event) // 调试用，确认字段名对不对

    const d = event.data ?? {} // 真实数据包在 event.data 里，不是直接挂在 event 上（已实测确认）

    if (event.type === 'approval/asked') {
      pendingApprovals.add(d.id)
      enterThinking()
    } else if (event.type === 'approval/decided') {
      pendingApprovals.delete(d.id)
      exitThinkingIfNoPending()
    } else if (event.type === 'tool/call' && d.name === 'ask_user_question') {
      pendingQuestions.add(d.callId)
      enterThinking()
    } else if (event.type === 'tool/result' && pendingQuestions.has(d.callId)) {
      pendingQuestions.delete(d.callId)
      exitThinkingIfNoPending()
    }
  }, { global: true } as any)

  // ctx.effect 是 Cordis 的"可撤销副作用"：插件被卸载时，这里 return 的
  // 清理函数会自动执行，不用自己操心什么时候该关服务
  ctx.effect(() => {
    return () => {
      clearIdleTimers()
      wss.close()
    }
  })

  console.log('[pet-bridge] 桌宠桥接已启动，监听 ws://127.0.0.1:8787')
}

