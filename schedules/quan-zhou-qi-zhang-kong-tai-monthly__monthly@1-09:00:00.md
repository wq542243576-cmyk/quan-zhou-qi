---
id: quan-zhou-qi-zhang-kong-tai-monthly
enabled: true
owner: space:quan-zhou-qi-zhang-kong-tai
execution:
  kind: space_action
  slug: quan-zhou-qi-zhang-kong-tai
  action: refreshPeriod
  args: {"period":"monthly"}
mode: task
schedule:
  kind: monthly
  timezone: Asia/Shanghai
  time: 09:00:00
  dom: [1]
---
Invoke the web artifact's published scheduled action and retain its run history.
