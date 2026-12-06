import type { AiModel, AiProviderId } from '../backend'

export const AI_PROVIDERS = ['anthropic', 'openai'] as const

export const AI_TEST_PROVIDER_STORAGE_KEY = 'leetcoder.ai-test-provider'
export const LLM_MODEL_STORAGE_KEY = 'leetcoder.llm-model.anthropic'

export function readTestModelIds(storage: Storage | undefined): Partial<Record<AiProviderId, string>> {
  const ids: Partial<Record<AiProviderId, string>> = {}
  for (const provider of AI_PROVIDERS) {
    const id = storage?.getItem(`leetcoder.ai-test-model.${provider}`)
    if (id && modelProvider(id) === provider) ids[provider] = id
  }
  return ids
}

export function saveTestModelId(storage: Storage | undefined, provider: AiProviderId, modelId: string | null): void {
  const key = `leetcoder.ai-test-model.${provider}`
  if (modelId === null) storage?.removeItem(key)
  else if (modelId && modelProvider(modelId) === provider) storage?.setItem(key, modelId)
}

export function migrateTestModelPreferences(storage: Storage | undefined): void {
  const legacyId = storage?.getItem(LLM_MODEL_STORAGE_KEY)
  if (!storage || legacyId === null || legacyId === undefined) return
  if (legacyId) {
    const provider = modelProvider(legacyId)
    if (!readTestModelIds(storage)[provider]) {
      saveTestModelId(storage, provider, legacyId)
      // The old explicit pin took precedence over the saved automatic provider.
      storage.setItem(AI_TEST_PROVIDER_STORAGE_KEY, provider)
    }
  }
  storage.removeItem(LLM_MODEL_STORAGE_KEY)
}

export function readPreferredTestProvider(storage: Storage | undefined): AiProviderId | undefined {
  const provider = storage?.getItem(AI_TEST_PROVIDER_STORAGE_KEY)
  return AI_PROVIDERS.find((id) => id === provider)
}

export const AI_PROVIDER_NAMES: Record<AiProviderId, string> = {
  anthropic: 'Claude',
  openai: 'OpenAI',
}

export function modelProvider(model: string | Pick<AiModel, 'id' | 'provider'>): AiProviderId {
  if (typeof model !== 'string' && model.provider) return model.provider
  const id = typeof model === 'string' ? model : model.id
  return /^(gpt-|o\d)/.test(id) ? 'openai' : 'anthropic'
}

export function keyControlId(provider: AiProviderId, control: string): string {
  return `#llm-${control}${provider === 'openai' ? '-openai' : ''}`
}
