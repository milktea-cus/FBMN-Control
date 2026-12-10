# Read-only inspection trigger

The provider inventory can run via workflow_dispatch or an explicit repository-owner comment `/inspect fbmn providers <exact-main-SHA>`. This gives the connected GitHub tools a way to execute the approved read without a manual Actions button. The command is accepted only from the human repository owner on the canonical repository/default main revision; edited comments, bots, wrong SHA and PR branch runs are rejected. It does not execute the existing prisma-deploy workflow, grant a production approval, create an environment or mutate provider resources.

Post the command only after the inspection PR is reviewed, merged, and exact-main CI succeeds. Script context checks repeat the workflow conditions, including exact comment body and sender identity. OIDC recipient/workspace checks and public-output filtering are unchanged. The workflow is read-only regardless of its trigger.
