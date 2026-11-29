# Rerun the reconciliation

1. [Download the rerun files](https://billing-replay.vercel.app/api/assets?path=published%2Frerun.zip) and unzip them on your computer.
2. Open [Settings in the shared workspace](https://billing-replay.vercel.app/workspace#settings). Under **Import a period**, select the extracted `period` folder. Choose **Validate folder**, then **Apply snapshot**. For a private run, follow the [local setup](README.md#run-locally) and use Settings there.
3. Open **Billing** to compare expected and issued charges. In **Period close**, select the proposed journal entry, then download **journal entries + support (.xlsx)**. The finding ID takes you to the inputs and formulas behind the entry.
4. In **Contracts**, upload the signed PDF from the extracted `amendment` folder. Compare the extracted terms to the signed page, enter your reviewer name, confirm the terms, and approve. Choose **View in Billing** to see the effect on the next bill preview.

[Return to the published October close](https://billing-replay.vercel.app/workspace?snapshot=published#summary). It stays fixed while other users import periods into the shared workspace.
