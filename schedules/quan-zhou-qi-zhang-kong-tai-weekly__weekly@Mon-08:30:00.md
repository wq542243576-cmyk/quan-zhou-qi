---
id: quan-zhou-qi-zhang-kong-tai-weekly
enabled: true
owner: space:quan-zhou-qi-zhang-kong-tai
execution:
  kind: space_action
  slug: quan-zhou-qi-zhang-kong-tai
  action: refreshPeriod
  args: {"period":"weekly"}
mode: task
schedule:
  kind: weekly
  timezone: Asia/Shanghai
  time: 08:30:00
  dow: [Mon]
---
Invoke the web artifact's published scheduled action and retain its run history.
