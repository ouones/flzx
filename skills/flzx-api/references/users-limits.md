# 用户与配额

除自身套餐外，本页管理操作均需管理员，使用 JSON POST。

## 普通用户

| 路径 | 请求体 |
|------|--------|
| `/api/v1/user/list` | `{}` |
| `/api/v1/user/create` | 用户配置，创建的是普通用户 |
| `/api/v1/user/update` | `id` 和用户配置 |
| `/api/v1/user/delete` | `{"id":2}`，仅可删除普通用户 |
| `/api/v1/user/package` | `{}`，当前用户自身套餐，普通用户可读 |

删除用户时，账号、授权、转发及相关计量记录在同一事务内删除。若返回 `code=0` 且 `data.warnings` 包含提示，账号已经删除，部分节点仍待清理。向用户转达警告，面板会自动重试节点清理，无需再次调用删除接口。

创建示例（用户名、密码由用户要求决定）：

```json
{"user":"example-user","pwd":"用户提供的密码","status":1,"tunnelIds":[1]}
```

`user` 去除首尾空白后须为 1 至 100 个 Unicode 字符。用户管理使用 `user`，登录使用 `username`。`tunnelIds` 会替换整个隧道授权集合。只修改配额时不要顺带发送一个不完整的授权列表。

新设或修改的 `pwd` 至少包含 6 个 Unicode 字符，UTF-8 编码不超过 72 字节，不能全是空白字符。密码中的首尾空格会保留。更新时省略 `pwd` 或传空字符串表示不改密码。

用户不再支持流量配额、到期时间、规则数上限或每月重置配置；旧客户端发送的 `expTime`、`flow`、`flowMiB`、`num`、`flowResetTime` 会被忽略。`status` 为 `1` 启用、`0` 禁用。`inFlow`、`outFlow` 仅展示真实流量。

账号或授权停用、移除时，面板会停用相应规则；重新启用授权不会自动恢复规则，需要手动调用 `/api/v1/forward/resume`。手动暂停的规则保持暂停。节点离线或下发失败时会重试，更新成功后仍需通过 `/api/v1/forward/list` 核对实际同步状态。

通过 `/api/v1/user/update` 的 `tunnelIds` 移除授权后，原规则保留并停用，原监听进入清理队列。恢复规则前要先重新授权。独立调用 `/api/v1/tunnel/user/remove` 会同时删除对应规则。两种方式都会在节点重连时重试未完成的清理。

## 隧道独立授权

| 路径 | 请求体 |
|------|--------|
| `/api/v1/tunnel/user/list` | `{"userId":1}` |
| `/api/v1/tunnel/user/assign` | `userId`、`tunnelId` 及下方配置 |
| `/api/v1/tunnel/user/update` | 授权记录的 `id` 及下方配置 |
| `/api/v1/tunnel/user/remove` | `{"id":授权记录ID}` |
| `/api/v1/tunnel/user/tunnel` | `{}`，当前用户可用线路 |

授权配置为 `status`。注意授权记录的 `id` 与 `tunnelId` 不同，更新前先查询 `/list`。

```json
{"userId":1,"tunnelId":2,"status":1}
```

授权停用会停用并阻止该隧道上的新规则和恢复，不影响其他隧道。授权不再配置流量、规则数、到期时间或重置日；限速功能及 `/api/v1/speed-limit/*` 接口已移除。
