<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, useTemplateRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { CircleAlert, LoaderCircle } from '@lucide/vue'
import { LoginError, useAuth } from '@/features/auth/composables/useAuth'
import { useLoginOptions } from './composables/useLoginOptions'
import { TurnstileVerificationError, useMagicLinkVerification } from './composables/useMagicLinkVerification'
import AuthAlert from './components/AuthAlert.vue'
import AuthShell from './components/AuthShell.vue'

const ERROR_KEYS: Record<string, string> = {
  rate_limited: 'auth.magicLink.errors.rateLimited',
  invalid_link: 'auth.magicLink.errors.invalidLink',
  magic_link_verification_failed: 'auth.magicLink.errors.verification',
  magic_link_verification_unavailable: 'auth.magicLink.errors.verification',
}

const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const { loginWithMagicLink } = useAuth()
const { fetchLoginOptions } = useLoginOptions()
const { verify } = useMagicLinkVerification()
const verificationContainer = useTemplateRef<HTMLElement>('verification')

const token = typeof route.query.token === 'string' ? route.query.token : ''
const errorKey = ref('')
const canRetry = computed(() => token !== '' && errorKey.value !== ERROR_KEYS.invalid_link)
let disposed = false

onBeforeUnmount(() => {
  disposed = true
})

onMounted(async () => {
  // Remove credentials before any third-party script can observe the current URL.
  if (route.query.token) await router.replace({ path: '/magic', query: {} })
  if (!disposed) await signIn()
})

function errorKeyFor(error: unknown): string {
  if (error instanceof LoginError && error.errorCode && ERROR_KEYS[error.errorCode]) return ERROR_KEYS[error.errorCode]!
  if (error instanceof TurnstileVerificationError) return 'auth.magicLink.errors.verification'
  return 'auth.magicLink.errors.signInFailed'
}

async function proveBrowser(sitekey: string): Promise<string> {
  const container = verificationContainer.value
  if (!container) throw new TurnstileVerificationError()
  return verify(container, sitekey)
}

async function signIn() {
  errorKey.value = ''
  if (!token) {
    errorKey.value = 'auth.magicLink.errors.noToken'
    return
  }

  try {
    const { magicLinkTurnstileSiteKey } = await fetchLoginOptions()
    const proof = magicLinkTurnstileSiteKey ? await proveBrowser(magicLinkTurnstileSiteKey) : undefined
    if (disposed) return
    await loginWithMagicLink(token, proof)
  } catch (error) {
    if (!disposed) errorKey.value = errorKeyFor(error)
  }
}

function goToLogin() {
  router.push('/login')
}
</script>

<template>
  <AuthShell :heading="errorKey ? t('auth.magicLink.loginFailed') : t('auth.magicLink.signingIn')">
    <div ref="verification" />
    <div v-if="!errorKey" class="flex py-2" role="status" :aria-label="t('auth.magicLink.signingIn')">
      <LoaderCircle :size="24" class="motion-safe:animate-spin text-primary" aria-hidden="true" />
    </div>

    <template v-else>
      <AuthAlert :icon="CircleAlert">
        {{ t(errorKey) }}
        <template v-if="canRetry" #action>
          <button type="button" class="font-medium underline focus-visible:ring-2 focus-visible:ring-ring" @click="signIn">
            {{ t('common.retry') }}
          </button>
        </template>
      </AuthAlert>
      <p class="mt-6 text-sm">
        <button
          type="button"
          class="font-medium text-primary hover:underline focus-visible:rounded-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          @click="goToLogin"
        >
          {{ t('auth.magicLink.goToLogin') }}
        </button>
      </p>
    </template>
  </AuthShell>
</template>
