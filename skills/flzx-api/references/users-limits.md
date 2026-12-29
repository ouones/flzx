# 管理员账号与已移除接口

本版只保留唯一管理员（`role_id: 0`，账号 ID 固定为 `1`）。所有管理操作使用管理员网页会话，所有服务器、隧道和转发规则均归管理员所有，不再需要用户或隧道授权记录。

以下旧接口已移除，调用会得到 HTTP 404：

| 已移除接口 |
|------|
| `/api/v1/user/list`、`/api/v1/user/create`、`/api/v1/user/update`、`/api/v1/user/delete`、`/api/v1/user/reset`、`/api/v1/user/package` |
| `/api/v1/tunnel/user/list`、`/api/v1/tunnel/user/assign`、`/api/v1/tunnel/user/update`、`/api/v1/tunnel/user/remove`、`/api/v1/tunnel/user/tunnel` |

管理员修改自己的用户名和密码使用 `POST /api/v1/user/updatePassword`，详见[认证与错误处理](./auth.md)。登录、会话、动态验证码、登录统计和通知设置保持不变。

新版不再支持流量配额、到期时间、规则数上限、每月重置、隧道授权或限速配置。兼容旧客户端提交的相关字段会被忽略，旧数据库不迁移，请使用新的空数据目录部署。
