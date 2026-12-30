---
layout: home

hero:
  name: FLZX
  text: 轻量个人流量转发面板
  tagline: 集中管理 Realm 转发节点，查看真实 TCP 与 UDP 流量并追踪完整转发路径。
  actions:
    - theme: brand
      text: 快速上手
      link: /guide/getting-started
    - theme: alt
      text: 在线演示
      link: https://shanyang242.github.io/flzx/demo/
    - theme: alt
      text: 界面预览
      link: /guide/preview
    - theme: alt
      text: GitHub
      link: https://github.com/shanyang242/flzx

features:
  - title: Realm 端口转发
    details: 支持 TCP / UDP 单跳转发、多入口、多目标轮询、IP 哈希和 PROXY Protocol。管理员可按服务器屏蔽 TCP 连接上的 HTTP、TLS 和 SOCKS。
  - title: 简洁转发配置
    details: 创建隧道和转发规则无需计费模式、倍率、限速、配额或到期配置；保留手动暂停与恢复，节点重新下发时复核隧道启用状态。
  - title: 完整路径与转发网络
    details: 按入口、中转和落地展示规则关系。完整路径根据可用宽度和内容横向或纵向排布。分组和表格只显示一次规则地址，并将延迟放在对应转发段旁。可在 IX 等第三方转发场景中手动标记端口互联，补全展示链路。地图只保留在概览。太平洋居中的 2D 世界地图按地区显示静态圆点，蓝色表示有受管服务器，橙色表示只有外部节点。线路可跨太平洋连续追踪。点选地区可查看两类成员和关联线路。服务器、隧道和转发页面独立管理。完整路径标注目标为服务器或外部节点。外部节点不计入服务器总数和在线率。
  - title: 运行概览
    details: 查看服务器、隧道、转发和近 24 小时流量。管理员可在线升级和卸载支持的脚本安装节点、查看到期提醒并订阅 Telegram 运维通知和每日流量报告。服务器和转发地址显示本地识别的归属地旗帜，管理员可手动纠正。
  - title: nftables 真实流量统计
    details: 通过节点侧 nftables（inet flzx_kernel）按端口统计真实上传与下载字节，服务器、隧道和转发规则分别展示，并保留近 24 小时历史趋势和手动重置。统计不套用倍率、不依赖用户结算；切换计量表时节点可补交未确认的计量回执，面板按回执去重。重置只清零累计显示，不改变规则启停状态。
  - title: 管理员账号安全
    details: 面板只保留唯一管理员，使用网页会话登录，最长 24 小时，可查看和退出登录设备，启用动态验证码。管理员可按来源 IP 查询登录结果，并选择是否启用 Telegram 提醒。
  - title: 两个面板容器
    details: Go 后端使用 SQLite，前端由 Nginx 提供服务。同一版本内可单独更新前端，面板和节点镜像支持 Linux AMD64 / ARM64。节点将控制、转发和流量统计分开运行，启动 Realm 前核对程序摘要。
---
