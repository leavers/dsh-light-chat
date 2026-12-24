# dsh-market 性能插件调研

调研日期：2026-12-23  
范围：dsh-market 插件索引快照（约 16,988 条记录）中与性能相关的条目，精读高相关仓库 README，并与 dsh-light-chat 当前实现对照。未安装或修改任何市场插件；本报告是设计调研，不是逐行源码审计。

## 结论

市场上**没有**与 dsh-light-chat 五项优化等价的完整方案。现有插件主要解决启动加载、工具 schema 瘦身、会话归档、测量诊断或通过补丁修改宿主内部实现。本插件继续在自有插件边界内实现原生优化是合理的，不依赖市场插件。

## 相关插件与可借鉴点

| 插件 | 已观察到的做法 | 对本项目的价值 |
| --- | --- | --- |
| [dsh-qingzhou](https://github.com/TsubasaKotori/dsh-qingzhou) | 使用官方 `sessions.bufferOlder()` 收窄已加载历史窗口；默认关闭的行级 `content-visibility`；滚动锚点保护、布局偏移证据阈值和熔断；切换会话后停顿、流式期间不注入 | 最接近历史窗口与按需加载；可借鉴官方接口优先、滚动定位保护、置信度熔断，但它没有目标轮居中的窗口和 LRU 页缓存 |
| [dsh-scroll-boost](https://github.com/TWFU-wcy/dsh-scroll-boost) | 实测高度缓存、读写分批、滚动时暂停；聚焦、选区、展开和媒体等交互豁免；隐藏后高度回滚 | 可借鉴高度记录的读写分离、空闲切片、交互保护和高度的可信回滚 |
| [dsh-chat-perf-css](https://github.com/Light-EI/dsh-chat-perf-css) | 少量 CSS 优化 Chat 显示路径 | 其中关于占位高度错误会破坏 DSH `getBoundingClientRect` 定位的警告，支持我们的高度对账与失败回退；不建议直接安装其依赖宿主类名的 CSS |
| [dsh-perf-hud](https://github.com/yanzhaohui1999/dsh-perf-hud) | 复用现有 rAF、自动记录 Long Animation Frames、打开成本基准、隐藏标签页间隔不计卡顿 | 可借鉴观测协议和降级触发方式；它是只读诊断插件，可以并存，但不应成为性能优化的依赖 |
| [dsh-session-accordion](https://github.com/ayuanxx-max/dsh-session-accordion) | 单一 DOM 写入点、事件驱动、无额外定时器 | 支持我们合批提交和减少排程开销的方向 |
| dsh-market-index-cache | TTL 与失效策略 | 只适合本插件诊断/偏好缓存，不适用于会话事件窗口 |

## 不建议安装或照搬

- **dsh-light-guard、dsh-bug-perf 等宿主补丁类插件**：会包装或补丁 `SessionEventStream`、`RemoteStream`、`sessionController`、`WebSocket` 等内部实现，和当前版本的耦合很强，违反“不魔改 DSH”的边界。
- **dsh-lazy-mount、dsh-boot-meter、dsh-lazy-tools、dsh-mcp-lazy**：分别偏向启动、工具 schema 或 MCP 加载，与聊天历史窗口和叶子组件休眠不是同一问题。
- **dsh-fast 等启动优化类插件**：不解决长会话渲染。

## 与本项目五项优化的对应关系

1. **高度对账 + 双带迟滞**：市场的锚点保护和高度回滚验证了方向；我们的近带/远带 IntersectionObserver、交互保护和失败熔断更具体。
2. **content-visibility 混合层**：市场已有行级尝试；我们把休眠卸载作为主路径，仅对必须保留 DOM 的交互对象使用 `content-visibility` 跳绘制。
3. **有界历史页缓存 + 视口补满**：dsh-qingzhou 的窗口收窄是最接近的方案，但没有目标轮窗口与有界页缓存。
4. **按密度自适应窗口**：未发现现成实现。
5. **宿主展开预挂载 + 空闲预热**：可借鉴 dsh-session-accordion 的事件驱动写入点和 dsh-scroll-boost 的空闲切片；仍由本插件维护宿主属性展开时的可见性恢复与相邻轮预热。

## 参考边界

上述判断来自市场索引检索和 README 精读；插件行为可能随版本变化。本项目不直接复制市场插件代码，也不将其作为运行时依赖。
