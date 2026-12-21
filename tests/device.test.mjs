import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomInt } from 'node:crypto'
import { issue, signIn } from '../web/library.js'
import { readCode, sealCode, unsealCode } from '../web/device.js'

test('Setup accepts a private code or a single code line in a text file', async () => {
  const { privateCode, publicKey } = await issue()
  const other = await issue()
  assert.equal(readCode(privateCode), privateCode)
  assert.equal(readCode('LMC Games\r\n\r\n' + privateCode + '\r\n\r\nKeep private.'), privateCode)
  for (const text of ['', publicKey, privateCode.slice(1), privateCode + 'a',
    privateCode.slice(0, -1) + '!', privateCode + '\n' + other.privateCode]) {
    assert.throws(() => readCode(text))
  }
})

test('A browser record survives cloning and requires the correct short password', async () => {
  const { privateCode, publicKey } = await issue()
  const password = '0' + randomInt(10000, 100000)
  await assert.rejects(sealCode(privateCode, password.slice(1)))
  const saved = structuredClone(await sealCode(privateCode, password))
  assert.equal(saved.deviceKey.extractable, false)
  assert.match(saved.deviceKey.algorithm.name, /^AES-/)
  await assert.rejects(crypto.subtle.exportKey('raw', saved.deviceKey))
  for (const secret of [password, privateCode]) {
    assert.equal(JSON.stringify(saved).includes(secret), false)
    for (const data of Object.values(saved)) {
      if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) {
        assert.equal(Buffer.from(data).includes(secret), false)
      }
    }
  }
  await assert.rejects(unsealCode(saved, password + '0'))
  const recovered = await unsealCode(saved, password)
  assert.equal(recovered, privateCode)

  const member = { id: crypto.randomUUID(), publicKey, active: true }
  const directory = { members: [member] }
  assert.equal((await signIn(directory, recovered)).id, member.id)
  member.active = false
  await assert.rejects(signIn(directory, recovered))
})
