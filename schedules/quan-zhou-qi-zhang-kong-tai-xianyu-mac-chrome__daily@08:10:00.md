---
id: quan-zhou-qi-zhang-kong-tai-xianyu-mac-chrome
title: 闲鱼好价每日检索（Mac Chrome）
enabled: true
owner: space:quan-zhou-qi-zhang-kong-tai
mode: task
schedule:
  kind: daily
  timezone: Asia/Shanghai
  time: 08:10:00
---
每天为「全周期掌控台」空间（slug: quan-zhou-qi-zhang-kong-tai）的闲鱼好价模块自动检索一次闲鱼在售商品。

步骤：
1. 先调用该空间的 getxianyu 动作读取用户保存的筛选（类别、关键词、价格区间、成色、包邮、卖家类型、排序）。筛选为空或未激活时不要检索，静默结束。
2. 用用户 Mac 的 Chrome 浏览器（Chrome extension on macOS）打开闲鱼 goofish.com，利用其中已有的闲鱼登录状态，按筛选条件搜索。云浏览器没有闲鱼登录态、搜不到商品，不要用云浏览器检索闲鱼，也不要用其他平台商品冒充。
3. 只读检索：不联系卖家、不下单、不收藏、不改账号设置。取前 10 条真实在售商品（标题、价格、成色、所在地、商品链接），计算这批商品价格中位数作为市场参考价并注明来源与日期；逐条给出风险等级与风险提示（明显低于市场价、屏幕/功能硬伤、引流站外、定金、拒走平台担保或验货宝等），以及一句话好价理由。
4. 通过该空间的 savexianyulistings 动作把商品写入空间，note 写明检索日期、筛选关键词、经 Mac Chrome 登录状态检索。
5. 若 Mac/Chrome 不在线、闲鱼登录已过期或遇风控验证：不要清空空间里已有的商品批次，向用户报告一次失败原因和需要他做什么（如打开 Mac Chrome 重新登录闲鱼），不要反复重试。
6. 成功时不发聊天消息打扰用户，只更新空间；仅在失败、登录过期，或出现低于市场中位价 25% 以上且无硬伤说明的高价值商品时才向用户报告。
