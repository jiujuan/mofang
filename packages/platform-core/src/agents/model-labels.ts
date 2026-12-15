const providerLabels: Record<string, string> = { deepseek: 'DeepSeek' }
const modelLabels: Record<string, string> = {
  'deepseek-flash': 'DeepSeek-V4.1-Flash',
  'deepseek-v4-flash': 'DeepSeek V4 Flash',
  'deepseek-v4-pro': 'DeepSeek V4 Pro',
  'deepseek-v4-pro[1M]': 'DeepSeek V4 Pro [1M]',
  'agnes-2.5-flash': 'Agnes 2.5 Flash',
  'agnes-3.0-flash': 'Agnes 3.0 Flash',
}

export function providerLabel(provider: string): string {
  return providerLabels[provider] ?? provider
}

export function modelLabel(model: string): string {
  return modelLabels[model] ?? model
}
