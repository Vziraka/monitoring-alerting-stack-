// AI Anomaly Detector for COMET platform
// Queries Prometheus → formats metrics → sends to Claude Haiku → alerts Slack if anomalies found
// Deployed as a K8s CronJob running every 5 minutes

const Anthropic = require('@anthropic-ai/sdk');
const axios = require('axios');

// Query a single PromQL expression via the Prometheus HTTP API
// Returns the most recent scalar value as a string, or '0' if no data
async function queryPrometheus(prometheusUrl, query) {
  const url = `${prometheusUrl}/api/v1/query`;
  const res = await axios.get(url, { params: { query } });
  const result = res.data.data.result;
  if (!result || result.length === 0) return '0';
  return result[0].value[1]; // [timestamp, value] tuple — we want the value
}

// Collect all COMET metrics from Prometheus in parallel
async function collectMetrics(prometheusUrl) {
  const [errorRate, p95Latency, cpuUsage, podRestarts] = await Promise.all([
    queryPrometheus(prometheusUrl,
      'sum(rate(http_errors_total[5m])) / sum(rate(http_requests_total[5m]))'
    ),
    queryPrometheus(prometheusUrl,
      'histogram_quantile(0.95, sum(rate(http_request_duration_seconds_bucket[5m])) by (le))'
    ),
    queryPrometheus(prometheusUrl,
      'sum(rate(container_cpu_usage_seconds_total{namespace="comet"}[5m]))'
    ),
    queryPrometheus(prometheusUrl,
      'sum(increase(kube_pod_container_status_restarts_total{namespace="comet"}[15m]))'
    ),
  ]);
  return { errorRate, p95Latency, cpuUsage, podRestarts };
}

// Convert raw Prometheus values to human-readable text for Claude
// This is the prompt that Claude receives — keep it structured so Claude can be consistent
function buildPrompt(metrics) {
  const errorPct = (parseFloat(metrics.errorRate || 0) * 100).toFixed(2);
  const latencyMs = (parseFloat(metrics.p95Latency || 0) * 1000).toFixed(0);
  const cpuPct = (parseFloat(metrics.cpuUsage || 0) * 100).toFixed(2);
  const restarts = parseFloat(metrics.podRestarts || 0).toFixed(0);

  return `You are an SRE monitoring the COMET B2B procurement platform running on Kubernetes.
Analyze these metrics from the last 5 minutes and identify any anomalies:

- error rate: ${errorPct}%
- p95 latency: ${latencyMs}ms
- CPU usage: ${cpuPct}%
- pod restarts in last 15 min: ${restarts}

Normal thresholds:
- error rate: < 1% is healthy, 1-5% is warning, > 5% is CRITICAL
- p95 latency: < 200ms is healthy, 200-400ms is warning, > 400ms is CRITICAL
- CPU: < 60% is healthy, 60-80% is warning, > 80% is CRITICAL
- pod restarts: 0 is healthy, 1-3 is warning, > 3 is CRITICAL

Respond in exactly this format:
Line 1: CRITICAL, WARNING, or OK (one word only)
Line 2 onwards: Specific findings and recommended immediate actions, or "All metrics within normal range."`;
}

// Determine if Claude flagged something worth paging about
// Only CRITICAL or WARNING responses get sent to Slack — OK is silent
function parseCriticalFindings(claudeResponse) {
  const firstLine = claudeResponse.trim().split('\n')[0].trim().toUpperCase();
  return firstLine === 'CRITICAL' || firstLine === 'WARNING';
}

// Format the Slack message with appropriate emoji and structure
function formatSlackMessage(claudeResponse) {
  const firstLine = claudeResponse.trim().split('\n')[0].trim().toUpperCase();
  const emoji = firstLine === 'CRITICAL' ? ':rotating_light:' : ':warning:';
  return {
    text: `${emoji} *AI Anomaly Detection — COMET Platform*\n\n${claudeResponse}\n\n_Powered by Claude Haiku_`,
  };
}

async function run() {
  const prometheusUrl = process.env.PROMETHEUS_URL
    || 'http://kube-prometheus-stack-prometheus.monitoring:9090';
  const slackWebhookUrl = process.env.SLACK_WEBHOOK_URL;
  const anthropicApiKey = process.env.ANTHROPIC_API_KEY;

  if (!slackWebhookUrl || !anthropicApiKey) {
    console.error('ERROR: Missing required env vars: SLACK_WEBHOOK_URL, ANTHROPIC_API_KEY');
    process.exit(1);
  }

  console.log(`[${new Date().toISOString()}] Collecting metrics from Prometheus...`);
  const metrics = await collectMetrics(prometheusUrl);
  console.log('Metrics:', JSON.stringify(metrics));

  const client = new Anthropic({ apiKey: anthropicApiKey });
  const prompt = buildPrompt(metrics);

  console.log('Sending metrics to Claude Haiku for analysis...');
  const message = await client.messages.create({
    model: 'claude-haiku-4-5-20251001',  // Haiku: fast and cheap for automated monitoring tasks
    max_tokens: 512,
    messages: [{ role: 'user', content: prompt }],
  });

  const claudeResponse = message.content[0].text;
  console.log('Claude analysis:', claudeResponse);

  const hasCriticalFindings = parseCriticalFindings(claudeResponse);

  if (hasCriticalFindings) {
    console.log('Anomaly detected — posting to Slack...');
    const slackMessage = formatSlackMessage(claudeResponse);
    await axios.post(slackWebhookUrl, slackMessage);
    console.log('Slack alert sent successfully.');
  } else {
    console.log('All metrics normal — no alert needed.');
  }
}

module.exports = { buildPrompt, parseCriticalFindings, formatSlackMessage, collectMetrics, run };

// Only execute run() when this file is run directly (not imported by tests)
if (require.main === module) {
  run().catch(err => {
    console.error('Anomaly detector failed:', err.message);
    process.exit(1);
  });
}
