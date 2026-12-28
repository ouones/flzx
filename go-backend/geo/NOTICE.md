# IP 归属地数据

- 数据源：DB-IP IP to Country Lite（MMDB，国家级）
- 版本：2026-12（每月发布）
- 来源页面：https://db-ip.com/db/download/ip-to-country-lite
- 格式说明：https://db-ip.com/db/format/ip-to-country-lite/mmdb.html
- 许可：Creative Commons Attribution 4.0 International（CC BY 4.0）
  https://creativecommons.org/licenses/by/4.0/
- 署名：IP Geolocation by DB-IP（https://db-ip.com）

面板随镜像分发从上述来源取得的 `dbip-country-lite-2026-12.mmdb.gz`，构建时校验：

- 压缩包 SHA-256：`377db6bea7629904eace4bfc84291d1bf9008bc05c71a1b24af2ffa37b10c521`
- 解压后 `country.mmdb` SHA-256：`83d74f5ddede7aa8a842e4025318f5428e06db969593a9210b92c80b17c09c1d`

运行时只读取本地 `/app/geo/country.mmdb`，不向外部服务提交待查 IP。数据每月更新时，请同时更新 `VERSION`、本说明、`fetch.sh` 中的版本与摘要，并在使用归属地结果的页面保留 DB-IP 署名链接。

固定测试样本位于 `go-backend/internal/geo/testdata/sample.mmdb`，由测试代码生成，仅用于自动化测试，不是线上数据。
