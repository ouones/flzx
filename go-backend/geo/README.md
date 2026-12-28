# 归属地库打包

`fetch.sh` 固定下载并校验 DB-IP Country Lite 2026-12，输出 `country.mmdb`。面板镜像把数据库和 `NOTICE.md`、`LICENSE-DB-IP.txt` 一起放到 `/app/geo/`，运行时通过 `FLZX_GEO_DB_PATH`（默认 `/app/geo/country.mmdb`）读取，也可用 `GEO_DB_PATH`。库缺失或损坏时归属地返回未知/内网，服务器和转发管理继续可用。

本地开发如未准备数据库，保持默认路径即可；单元测试使用 `internal/geo/testdata/sample.mmdb`。
