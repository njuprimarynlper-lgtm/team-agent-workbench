const labels: Record<string, string> = { none: '关闭', false: '关闭', true: '开启', minimal: '最少', low: '低', medium: '中', high: '高', xhigh: '超高', max: '最大', ultra: '极高' };

export function reasoningEffortLabel(id?: string, name?: string) {
  return id ? labels[id] || name || id : '';
}
