// Unit tests for anomaly detector
// All external calls (Prometheus, Claude, Slack) are mocked — we test logic only

const { buildPrompt, parseCriticalFindings, formatSlackMessage } = require('../src/index');

describe('buildPrompt', () => {
  it('converts error rate to percentage string', () => {
    const prompt = buildPrompt({ errorRate: '0.03', p95Latency: '0', cpuUsage: '0', podRestarts: '0' });
    expect(prompt).toContain('error rate: 3.00%');
  });

  it('converts p95 latency to milliseconds', () => {
    const prompt = buildPrompt({ errorRate: '0', p95Latency: '0.15', cpuUsage: '0', podRestarts: '0' });
    expect(prompt).toContain('p95 latency: 150ms');
  });

  it('converts CPU to percentage string', () => {
    const prompt = buildPrompt({ errorRate: '0', p95Latency: '0', cpuUsage: '0.4', podRestarts: '0' });
    expect(prompt).toContain('CPU usage: 40.00%');
  });

  it('includes the word anomal in the prompt', () => {
    const prompt = buildPrompt({ errorRate: '0', p95Latency: '0', cpuUsage: '0', podRestarts: '0' });
    expect(prompt.toLowerCase()).toContain('anomal');
  });

  it('handles missing/undefined values gracefully', () => {
    expect(() => buildPrompt({})).not.toThrow();
  });
});

describe('parseCriticalFindings', () => {
  it('returns true when Claude responds CRITICAL', () => {
    expect(parseCriticalFindings('CRITICAL\nError rate spiking to 12%')).toBe(true);
  });

  it('returns true when Claude responds WARNING', () => {
    expect(parseCriticalFindings('WARNING\np95 latency elevated at 350ms')).toBe(true);
  });

  it('returns false when Claude responds OK', () => {
    expect(parseCriticalFindings('OK\nAll metrics within normal range.')).toBe(false);
  });

  it('is case-insensitive for the first line', () => {
    expect(parseCriticalFindings('critical\nsome finding')).toBe(true);
    expect(parseCriticalFindings('warning\nsome finding')).toBe(true);
  });
});

describe('formatSlackMessage', () => {
  it('uses rotating_light emoji for CRITICAL', () => {
    const msg = formatSlackMessage('CRITICAL\nHigh error rate');
    expect(msg.text).toContain(':rotating_light:');
  });

  it('uses warning emoji for WARNING', () => {
    const msg = formatSlackMessage('WARNING\nElevated latency');
    expect(msg.text).toContain(':warning:');
  });

  it('includes AI Anomaly Detection header', () => {
    const msg = formatSlackMessage('CRITICAL\nSomething bad');
    expect(msg.text).toContain('AI Anomaly Detection');
  });

  it('returns object with text property', () => {
    const msg = formatSlackMessage('OK\nAll clear');
    expect(msg).toHaveProperty('text');
    expect(typeof msg.text).toBe('string');
  });
});
