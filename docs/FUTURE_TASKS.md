# Future tasks

Work that has been deliberately put off until later. These are not open questions (see
[QUESTIONS.md](QUESTIONS.md)) or feature work (see [ROADMAP.md](ROADMAP.md)). Add an item when a
decision is "not yet", and note what should trigger it.

## Legal

- [ ] **Have a lawyer review the contributor agreement (`CLA.md`).** It is a draft modeled on the
      Apache Individual CLA and is marked DRAFT.
      _Trigger:_ before the repo goes public or accepts its first outside pull request.
- [ ] **Corporate contributor agreement.** Section 4(a) of `CLA.md` refers to a Corporate CLA,
      which doesn't exist yet.
      _Trigger:_ the first contributor who contributes on behalf of their employer.
- [ ] **Decide whether to move stewardship to a company.** Trevor Ewen holds the contributor grants
      personally. `CLA.md` defines "Steward" to include successors and assignees, so the rights
      can be transferred later.
      _Trigger:_ forming a company to sell commercial licenses or hosting.
- [ ] **Original subscription document templates, written with securities counsel.**
      _Trigger:_ before any real offering runs on the platform.

## Product

- [ ] **Integrate an external e-signature service.** Subscriptions are signed in-house today (a
      hash-bound record of the signed data, with PDF generation planned). Put an open-source or
      commercial signing service behind the same signing interface as an option.
      _Trigger:_ a customer or counsel asks for a third-party signature audit trail, or after
      in-house PDF signing ships.
