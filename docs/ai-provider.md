# Activate the optional open-weight model

The configured provider must support HTTPS OpenAI-compatible chat completions, bearer authorization and function calling. The suggested lightweight hosted option is Groq's `openai/gpt-oss-20b` (Apache-2.0 open-weight model). No model runs on the 4 GB Azure VM. Provider availability and quotas depend on the account; check them before enabling. Obtain a key privately at [Groq Console](https://console.groq.com/keys). In the VM's **private** `.env.azure` (or local untracked `.env`), set:

```dotenv
SUPPORT_API_BASE_URL=https://api.groq.com/openai/v1
SUPPORT_MODEL=openai/gpt-oss-20b
# SUPPORT_API_KEY=<enter your private key locally; never commit or share>
SUPPORT_MODEL_RPM=8
SUPPORT_MODEL_RPD=80
```

Set the actual key in the private file, permissions 600 on the VM. Recreate only the API container after merging and deploying this build. Use `config --quiet`, never print the expanded configuration. Test a real assistant question and verify the `Model-assisted` indicator; local mode is the safe fallback and is not proof of successful inference. Defaults without overrides remain the existing OpenAI-compatible configuration, `gpt-5-mini`; the key is optional. Redis atomically caps the shared provider request budget (8/minute, 80/UTC day by default), with two provider calls in flight per API process and a 4.5-second inference deadline. Portal questions are limited to 12/minute/actor. These are application limits, not a guarantee of a free provider plan or a spending cap. Keep any provider billing disabled for the evaluation.

See [assistant boundaries](application.md#grounded-application-assistants) and [architecture](../ARCHITECTURE.md) for details.
