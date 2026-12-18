# 3 AI Projects for DevOps Engineers — build guide
DM resource for the “PROJECT” keyword reel.

## Project 1: AI Dockerfile Generator (beginner, 1 weekend)
Stack: Ollama (local LLM), Python, Docker.
1. Install Ollama and pull a small coding model.
2. Write a Python script that scans a repo (language, framework, entry point, dependencies).
3. Send that summary to the local model and ask for a production Dockerfile.
4. Build the image. If the build fails, feed the error back to the model and retry (max 3 loops).
5. Push to GitHub with a README showing before/after.
Skills shown: containers, automation, working with LLMs locally, error handling.

## Project 2: Serve an LLM on Kubernetes (intermediate, 1–2 weekends)
Stack: vLLM, Kubernetes, Prometheus, Grafana.
1. Deploy vLLM with a small open model as a Kubernetes Deployment.
2. Add a Service + Ingress so you can call it like an API.
3. Scale to 2–3 replicas and watch how requests are routed.
4. Add Prometheus scraping and a Grafana dashboard: latency, tokens/sec, GPU/CPU usage.
5. Load-test it and write down where it breaks.
Skills shown: Kubernetes in production, model serving, observability, scaling.

## Project 3: AIOps Incident Assistant (advanced, 2 weekends)
Stack: Kubernetes, GitOps (Argo CD), an LLM API, Slack/webhook alerts.
1. Deploy a small app via Argo CD so every change is in Git.
2. Collect pod logs, events and alerts into one place.
3. Send the failing logs to an LLM and ask for: summary, likely root cause, suggested fix.
4. Post that summary to Slack/Discord automatically.
5. Break the app on purpose (bad image tag, OOM, wrong env var) and check the assistant catches it.
Skills shown: GitOps, incident response, AIOps, automation.

## How to use this
Pick ONE project. 1 hour a day. Push to GitHub daily, even if it is broken.
A finished small project beats three half-started big ones.