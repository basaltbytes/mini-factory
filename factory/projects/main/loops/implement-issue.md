---
trigger:
  on: issue
  label: ready-for-agent
  if: >-
    item.state == "OPEN" &&
    !item.closedByPullRequestsReferences.nodes.exists(pr, pr.state == "OPEN")
labels:
  on_start:
    add: [agent-working]
    remove: [ready-for-agent]
  outcomes:
    pull-request-opened:
      when: You pushed your commits and opened the pull request.
      remove: [agent-working]
agent: developer
---

Complete issue #{{ item.number }}: {{ item.title }}.

{{ item.body }}

Create a branch, implement the issue following the repository instructions,
run local checks, and push your commits. Open a non-draft pull request whose
body includes `Closes #{{ item.number }}`. Do not merge it.
