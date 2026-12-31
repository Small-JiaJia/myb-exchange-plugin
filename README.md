# myb-exchange-plugin

米游币自动兑换插件，适用于 [Miao-Yunzai](https://github.com/yoimiya-kokomi/Miao-Yunzai)。

支持限时商品查看、兑换计划、到点抢兑、余额查询和收货地址管理。
支持实物商品、游戏道具和米游社账号商品：实物商品需要收货地址；游戏道具发放到对应游戏角色；米游社账号商品发放到当前米游社账号。

> 本项目后续由 AI 辅助编写，不保证兼容所有 Yunzai 分支。遇到问题请带上日志自行排查。

## 安装

```bash
cd Yunzai
git clone https://github.com/Small-JiaJia/myb-exchange-plugin.git ./plugins/myb-exchange-plugin
```

无需额外安装依赖，使用 Yunzai 主项目提供的 npm 包。

## 前置

1. 配合 [xiaoyao-cvs-plugin](https://github.com/Small-JiaJia/xiaoyao-cvs-plugin) 使用，米游社凭据统一由 xiaoyao 读取和保存；先发送 `#扫码绑定` 完成绑定。
2. QQBot 接入使用 Lain-plugin。
3. 通过本体 `#uid` 设置各游戏主 UID，用于虚拟商品接收。

## 指令

| 指令 | 说明 |
| --- | --- |
| `#米游币商品 [类别]` | 查看商品列表（图片 + 文字版，含商品 ID） |
| `#米游币兑换<类别><序号>` | 按当前列表序号添加计划 |
| `#米游币兑换 <商品ID> [UID]` | 按商品 ID 添加计划（推荐，可用 UID 指定接收角色） |
| `#兑换计划` | 查看兑换计划 |
| `#兑换计划删除<序号>` | 删除对应计划并停止后续提交；已提交的请求无法撤回，请核对兑换记录 |
| `#米游币查询` | 查询米游币余额 |
| `#米游币地址` | 设置/查看收货地址；群聊只显示脱敏信息 |
| `#米游币兑换帮助` | 查看帮助 |

## 配置

已提供 Guoba 面板支持，可修改 `config/config.yaml` 中的主要参数，包括线程数、重试间隔、请求超时、开售窗口、兑换指令超时和健康检查周期。

- `exchange.exchangeWindowMs`：从开售时刻起计算，默认 `5000` 毫秒；到期后不再发起新请求。
- `exchange.retryCount`：每线程最多额外重试次数，默认 `2`，设为 `0` 时每线程最多提交一次。
- `exchange.boundaryGraceMs`：开售边界容错，默认 `3000` 毫秒；边界内收到 `-2102/-2001/2026` 不立即判失败，继续按原节奏尝试。
- 若窗口结束只剩系统繁忙/限流/超时等未确认结果，计划显示“⚠️ 结果未确认”，提示到米游社兑换记录核实，不误报确定失败。
- 首次提交前保存保护标记；无法保存时不提交。重启时有标记但没有最终结果的计划按未确认处理，不自动重发。
- 自动读取米游社接口响应自带的 HTTP `Date` 头校准本地时钟偏差；无 `Date` 或偏差超过 5 分钟时忽略。
- `exchange.accountConcurrency`：同一账号并发请求上限，默认 `1`，降低同账号并发导致的系统繁忙/风控。
- `exchange.prewarmBeforeMs`：开售前账号/设备预热提前量，默认 `90000` 毫秒（90 秒）；启动/计划恢复时也会自动预热。
- `exchange.commandTimeoutMs`：仅限制 `#米游币兑换` 指令处理时间，默认 `60000` 毫秒，不影响开售窗口持续尝试流程。
- 面板只写本插件 `config.yaml`；米游社凭据仍由 xiaoyao 管理。

## 隐私

- 商品列表图片后附文字版，方便复制商品 ID。
- 群聊中 `#米游币地址`、多地址选择和 `#兑换计划` 只显示：省/市/区县 + `****（详细地址已隐藏）`、脱敏姓名（如 `张*`）、手机号后四位（如 `****1234`）；私聊显示完整信息。
- 群聊不依赖 QQBot 私聊权限即可完成地址选择和计划创建。
- 日志中对地址等敏感信息做脱敏处理。

## 致谢

- [Yunzai-Bot](https://github.com/Le-niao/Yunzai-Bot)
- [Miao-Yunzai](https://github.com/yoimiya-kokomi/Miao-Yunzai)
- [Lain-plugin](https://github.com/win-syswow64/Lain-plugin)
- [guoba-plugin-next](https://github.com/cchanlan/guoba-plugin-next)
- [xiaoyao-cvs-plugin](https://github.com/Ctrlcvs/xiaoyao-cvs-plugin)
- [nonebot-plugin-mystool](https://github.com/Ljzd-PRO/nonebot-plugin-mystool)

仅限学习交流，请勿用于商业用途。
