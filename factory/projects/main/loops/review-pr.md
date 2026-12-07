---
trigger:
  on: pr
  without: [agent-reviewing, agent-approved, agent-changes-requested]
  if: item.state == "OPEN" && !item.isDraft
labels:
  on_start:
    add: [agent-reviewing]
  outcomes:
    approved:
      when: You posted the review and it has no blocking finding.
      add: [agent-approved]
      remove: [agent-reviewing]
    changes-requested:
      when: You posted the review and it has at least one blocking finding.
      add: [agent-changes-requested]
      remove: [agent-reviewing]
agent: reviewer
---

Review pull request #{{ item.number }}: {{ item.title }}.

Read the diff with `gh pr diff {{ item.number }}` and the files it changes in the
current folder. Post one comment on the pull request with
`gh pr comment {{ item.number }}`: your findings, most serious first, or a
sentence saying that you found none. Do not push commits.
