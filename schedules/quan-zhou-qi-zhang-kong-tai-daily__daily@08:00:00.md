---
id: quan-zhou-qi-zhang-kong-tai-daily
enabled: true
owner: space:quan-zhou-qi-zhang-kong-tai
execution:
  kind: space_action
  slug: quan-zhou-qi-zhang-kong-tai
  action: refreshPeriod
  args: {"period":"daily"}
mode: task
schedule:
  kind: daily
  timezone: Asia/Shanghai
  time: 08:00:00
---
Invoke the web artifact's published scheduled action and retain its run history.
