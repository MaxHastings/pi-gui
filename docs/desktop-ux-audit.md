# Desktop workflow review · December 2026

A developer should be able to choose a direction, approve one change, step away and
return knowing what happened and what still needs a decision. Each action should make
its scope clear before it sends a message or changes a project.

## Where the experience broke down

A local session sample contained many threads with the same discovery label. Saved
prompt overrides survived an upgrade with little indication of how they differed from
the new defaults. Transcript selections and paragraph actions applied to different spans.
Typing a correction displaced Stop. These are observable problems. Session history
alone cannot establish how often someone uses a particular menu, so this pass keeps
the secondary tools accessible.

| Moment              | Decision                                                                                                                        | How to check                                                                                                                                    |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Starting work       | Keep one optional direction per project and its worktrees. Direct tasks and questions remain available.                         | Switch projects after saving a direction. Confirm each retains its own text.                                                                    |
| Choosing work       | Build and Maintain inspect without writing. A recommendation remains a draft until approval.                                    | Cancel Try this and inspect the working tree. Exercise Retry on a malformed recommendation.                                                     |
| Identifying work    | Use the first line of approved text as a concise title. Preserve named threads and avoid bulk renames or extra inference.       | Restart between discovery and approval. Compare the header, sidebar and approved task.                                                          |
| Selecting scope     | Highlighted words, whole replies and source selections have different boundaries. Show references before approval.              | Select part of a formatted reply. Check that surrounding text is absent and Cancel preserves an unsent message.                                 |
| Correcting a run    | Leave Stop in place. Offer steering and queuing where a draft is being written. Keep keyboard equivalents.                      | Stop while typing, queue an attachment, steer a live run and switch threads.                                                                    |
| Catching up         | Keep short patches and live writes visible. Fold large completed previews. Show the task on its captured change when available. | Expand and collapse a large write. Reopen the thread and check that Review pins the matching diff.                                              |
| Reporting a problem | Request fix reuses task approval. Send the problem with the visible prior task and changed paths as context.                    | Verify no send on opening or cancelling. Confirm an approved correction includes only the intended reference and instructions in fresh context. |
| Navigating          | Keep projects and recent threads near New thread. Keep Skills, Extensions and Settings one click away in the footer.            | Check narrow and wide windows, archive and restore, and a draft through restart.                                                                |
| Customizing         | Show which prompts differ, offer a comparison, and stage a reset before saving. Keep context policy independent.                | Compare, reset, discard and reset again. Verify the saved prompts and context toggle.                                                           |

## Deliberate limits

- A changed file shows a difference. Test results require separate evidence. Review stays
  tied to the captured turn. Concurrent work can contribute to the same capture.
- The repair reference lists up to 20 paths and an excerpt of long task text. It shows
  omissions and never includes file bodies automatically. The agent can inspect the checkout.
- Older generic titles remain in place. A future rename tool should offer a preview
  and preserve manual choices.
- Keep scheduled work, branching, worktrees, editor integration, terminal, model choice,
  skills and extensions. They support different engineering needs. Revisit their placement
  if observation shows repeated navigation friction.
- Prompt comparison uses the current shipped wording. The profile does not track which
  version introduced an override. Avoid claiming that a particular default changed.

For the next field trial, observe whether someone can find yesterday's task, understand
the result without rereading the transcript and request a precise correction without
restating the original task. A concrete failure in one of those steps should drive the
next change.
