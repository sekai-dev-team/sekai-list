<script setup lang="ts">
import { ref } from 'vue'
import { login, linearErrorMessage } from '../linear-api.ts'
import { init } from '../store.ts'

const modes = [
  { id: 'login', label: '账号登录', action: '登录 sekai list' },
  { id: 'register', label: '创建并绑定', action: '创建并绑定账号' },
  { id: 'rebind', label: '更新密钥', action: '更新密钥并登录' },
] as const
type Mode = (typeof modes)[number]
const mode = ref<Mode>(modes[0])
const username = ref<HTMLInputElement>()
const password = ref<HTMLInputElement>()
const apiKey = ref<HTMLInputElement>()
const remember = ref(true)
const busy = ref(false)
const error = ref('')

function selectMode(next: Mode) {
  if (busy.value || mode.value.id === next.id) return
  mode.value = next
  error.value = ''
}

function invalid(input: HTMLInputElement, message: string) {
  error.value = message
  input.focus()
}

async function submit() {
  if (busy.value || !username.value || !password.value) return
  // Read the actual inputs so password-manager autofill also works without input events.
  const name = username.value.value
  const secret = password.value.value
  const key = apiKey.value?.value.trim() ?? ''
  if (!/^[A-Za-z0-9_-]{3,32}$/.test(name)) {
    return invalid(username.value, '用户名需为 3–32 位，只能使用英文字母、数字、下划线或短横线。')
  }
  const length = Array.from(secret).length
  if (length < 10 || length > 128) return invalid(password.value, '密码需为 10–128 个字符。')
  if (apiKey.value && !key) return invalid(apiKey.value, '请粘贴你的个人 Linear API Key。')

  busy.value = true
  error.value = ''
  try {
    const pending = login(name, secret, mode.value.id, key, remember.value)
    if (apiKey.value) apiKey.value.value = ''
    await pending
    await init()
  } catch (cause) {
    error.value = linearErrorMessage(cause)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <form
    class="login"
    method="post"
    novalidate
    :aria-busy="busy"
    @submit.prevent="submit"
    @input="error = ''"
  >
    <h1>sekai list</h1>
    <div class="modes" role="group" aria-label="账号操作">
      <button
        v-for="item in modes"
        :key="item.id"
        type="button"
        :aria-pressed="mode.id === item.id"
        :disabled="busy"
        @click="selectMode(item)"
      >
        {{ item.label }}
      </button>
    </div>
    <p v-if="mode.id === 'rebind'" class="notice">
      请使用 sekai list 原密码和<strong>同一 Linear 用户</strong
      >的新密钥。更新后，所有设备上的原会话都会失效。
    </p>
    <p v-else class="notice">
      <strong>首次使用，请先加入团队的 Linear 工作区。</strong>
      {{
        mode.id === 'login'
          ? '然后选择「创建并绑定」。'
          : '绑定后，日常登录只需 sekai list 用户名和密码。'
      }}
    </p>

    <div class="field">
      <label for="username">用户名</label>
      <input
        id="username"
        ref="username"
        name="username"
        type="text"
        required
        autocomplete="username"
        autocapitalize="none"
        autocorrect="off"
        spellcheck="false"
        enterkeyhint="next"
        minlength="3"
        maxlength="32"
        pattern="[A-Za-z0-9_\-]{3,32}"
        placeholder="sekai list 用户名"
        :disabled="busy"
        :aria-describedby="mode.id === 'register' ? 'username-help' : undefined"
      />
      <p v-if="mode.id === 'register'" id="username-help">3–32 位英文字母、数字、下划线或短横线</p>
    </div>
    <div class="field">
      <label for="password">{{ mode.id === 'rebind' ? '原密码' : '密码' }}</label>
      <input
        id="password"
        :key="mode.id"
        ref="password"
        name="password"
        type="password"
        required
        :autocomplete="mode.id === 'register' ? 'new-password' : 'current-password'"
        :enterkeyhint="mode.id === 'login' ? 'go' : 'next'"
        :placeholder="mode.id === 'register' ? '设置 10–128 个字符的密码' : '输入 sekai list 密码'"
        :disabled="busy"
      />
    </div>
    <div v-if="mode.id !== 'login'" :key="mode.id" class="field">
      <label for="linear-key">个人 Linear API Key</label>
      <input
        id="linear-key"
        ref="apiKey"
        type="password"
        required
        autocomplete="off"
        autocapitalize="none"
        autocorrect="off"
        spellcheck="false"
        enterkeyhint="go"
        data-1p-ignore
        data-lpignore="true"
        placeholder="粘贴个人密钥"
        :disabled="busy"
      />
      <p>
        可在
        <a href="https://linear.app/settings/api" target="_blank" rel="noopener noreferrer"
          >Linear 设置</a
        >
        中创建个人密钥。
      </p>
    </div>
    <label class="remember">
      <input v-model="remember" type="checkbox" name="remember" :disabled="busy" />
      在此设备记住我 90 天
    </label>
    <p v-if="!remember" class="session-note">仅在当前标签页保持登录。</p>
    <p v-if="error" role="alert">{{ error }}</p>
    <button class="primary" type="submit" :disabled="busy">
      {{ busy ? '正在验证…' : mode.action }}
    </button>
  </form>
</template>

<style scoped>
.login {
  margin: clamp(18px, 6vh, 64px) auto 0;
  max-width: 400px;
  padding: 0 8px;
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 14px;
}
h1 {
  margin: 0;
  color: var(--g);
  font-size: 26px;
}
.modes {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  padding: 4px;
  border-radius: 14px;
  background: #f0f4f2;
}
.modes button {
  min-height: 44px;
  border-radius: 10px;
  color: #52645f;
}
.modes [aria-pressed='true'] {
  background: white;
  color: var(--g);
  font-weight: 600;
  box-shadow: 0 1px 4px #123c3020;
}
p {
  margin: 0;
  color: #52645f;
  font-size: 13px;
  overflow-wrap: anywhere;
}
.notice {
  padding: 10px 12px;
  background: var(--soft);
  border-radius: 12px;
  font-size: 14px;
}
strong,
a {
  color: #0b6754;
}
.field {
  display: grid;
  gap: 5px;
}
.field label {
  font-weight: 600;
}
.field input,
.primary {
  width: 100%;
  min-height: 46px;
  border-radius: 12px;
  font-size: 16px;
}
input:focus-visible {
  outline: 2px solid var(--g);
  outline-offset: 2px;
}
.remember {
  display: flex;
  align-items: center;
  gap: 9px;
  min-height: 44px;
  margin-block: -6px;
  cursor: pointer;
}
.remember input {
  margin: 0;
  width: 18px;
  height: 18px;
}
.session-note {
  margin: -10px 0 0 27px;
}
[role='alert'] {
  color: #a1382c;
  font-size: 14px;
}
</style>
