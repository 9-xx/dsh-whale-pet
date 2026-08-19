# dsh-whale-pet

一只蓝鲸桌宠，接 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness)（DSH）的真实 agent 状态自动换动作（敲代码中/思考/等审批/完成/睡眠……），还会在你的电脑上到处找别的桌宠（目前认得 ChatGPT 桌宠），凑过去"骚扰"一下。

![状态: idle/working/thinking/attention/waiting/done/sleeping](https://img.shields.io/badge/states-7-blue) ![license](https://img.shields.io/badge/license-MIT-green)

## 这个仓库两部分

- **仓库根目录**（`src/index.ts`）—— 真正的 DSH 插件。订阅 DSH 内部的 agent 事件，翻译成桌宠认识的状态，通过本地 WebSocket 广播出去。
- **`desktop-pet/`** —— 配套的桌面悬浮窗程序（Electron），负责真的把鲸鱼画出来、播放动画，接收上面插件广播的状态。

两者通过 `ws://127.0.0.1:8787` 通信，各自独立运行，装插件不代表桌宠会自动弹出来，还需要单独启动 `desktop-pet/`。

## 快速开始

### 1. 装插件

把这个仓库 clone 到本地：

```bash
git clone https://github.com/你的用户名/dsh-whale-pet.git
cd dsh-whale-pet
npm install
```

然后在你的 `deepseek-harness` 仓库根目录，启动时加上 `--patch` 指向这个仓库里的 `cordis.yml`：

```bash
pnpm dsh web --patch /绝对路径/dsh-whale-pet/cordis.yml
```

把 `/绝对路径/dsh-whale-pet` 换成你实际 clone 的路径，也记得打开 `cordis.yml` 把里面的占位路径换成同一个。

看到终端打出 `[pet-bridge] 桌宠桥接已启动，监听 ws://127.0.0.1:8787` 就说明装成功了。

> **也可以尝试** DSH 官方的 `dsh plugin add github:你的用户名/dsh-whale-pet` 一键安装方式——这个仓库把插件放在了根目录，理论上应该支持这种更简单的装法，但我们没有实测过（DSH 插件市场的具体 manifest 格式还在快速变化），如果这个不好使，用上面 `--patch` 那个方法，那个是经过完整验证的。

### 2. 装桌宠

```bash
cd desktop-pet
npm install
npm start
```

详见 [`desktop-pet/README.md`](./desktop-pet/README.md)——里面有完整的快捷键列表、每个状态怎么触发、"骚扰"功能怎么调的说明。

## 7 种状态

| 状态 | 触发条件 | 动作 |
|---|---|---|
| idle | 刚启动、DSH 还没干活 | 轻轻浮动 |
| working | DSH 正在跑任务 | 鳍肢拍动 |
| thinking | 正在等你批准操作 / DSH 反问了你问题 | 歪头冒问号 |
| waiting | 任务做完，等你下一步指示 | 浮动 + `···` 气泡 |
| attention | 等太久没理它 | 跃起 + 拍水 + 喷水 |
| done | 刚完成一个任务 | 开心弹一下 + 喷水 |
| sleeping | 闲置超过 2 分钟 | 闭眼 + Zzz |

## 已知限制

- 只在 macOS 上完整测试过；Windows 应该能跑（用的都是跨平台 API），但没有实测
- "骚扰"功能靠窗口标题 + 长宽比识别目标，换一个从没见过的桌宠可能识别不准，需要调 `desktop-pet/harass.js` 里的匹配规则
- DSH 本身还在快速迭代阶段，插件订阅的内部事件名字将来可能会变

## License

MIT
