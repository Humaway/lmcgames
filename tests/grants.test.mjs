import { test } from 'node:test'
import assert from 'node:assert/strict'
import { issue, signIn, signInGuest, updateKey, pack, header, grantLibrary, openPreview, openGame } from '../web/library.js'

test('Custom guest passphrases unlock the whole library and support replacement and disabling', async () => {
  const { privateCode, publicKey } = await issue()
  const directory = { version: crypto.randomUUID(), members: [{ id: 'owner', label: 'Owner', active: true, publicKey }] }
  const owner = await signIn(directory, privateCode)
  const password = crypto.randomUUID(), replacement = crypto.randomUUID()
  const login = phrase => signInGuest(JSON.parse(JSON.stringify(directory)), phrase)
  const add = (label, password) => updateKey(owner, { action: 'add', label, password })
  const makeGame = title => pack(owner, { title }, Uint8Array.of(1), new TextEncoder().encode(title))
  const preview = game => game.subarray(0, header(game).offset)
  const before = await makeGame('Before')
  await assert.rejects(add('Short', password.slice(0, 15)))
  await add('Player', password)
  await assert.rejects(add('Duplicate', password))
  await grantLibrary(owner, [preview(before)])
  const after = await makeGame('After')
  await assert.rejects(login(crypto.randomUUID()))

  async function playBoth(phrase) {
    assert.equal(JSON.stringify(directory).includes(phrase), false)
    const guest = await login(phrase)
    assert.equal(guest.isOwner, false)
    for (const [data, title] of [[before, 'Before'], [after, 'After']]) {
      const card = await openPreview(guest, preview(data))
      assert.equal(card.title, title)
      const result = await openGame(guest, card, data.subarray(card.offset))
      assert.equal(new TextDecoder().decode(result), title)
    }
    return guest.id
  }
  const id = await playBoth(password)
  await updateKey(owner, { action: 'disable', id })
  await assert.rejects(login(password))
  await updateKey(owner, { action: 'enable', id })
  assert.equal(await playBoth(password), id)
  await updateKey(owner, { action: 'change', id, password: replacement })
  await grantLibrary(owner, [preview(before), preview(after)])
  await assert.rejects(login(password))
  assert.equal(await playBoth(replacement), id)
})

test('The owner can grant existing and future games without replacing any game files', async () => {
  const { privateCode, publicKey } = await issue()
  const directory = { version: crypto.randomUUID(), members: [{ id: 'owner', label: 'Owner', active: true, publicKey }] }
  const owner = await signIn(directory, privateCode)
  const login = code => signIn(JSON.parse(JSON.stringify(directory)), code)
  const games = []
  async function addGame(title) {
    const payload = crypto.getRandomValues(new Uint8Array(32))
    const data = await pack(owner, { title }, Uint8Array.of(1, 2, 3), payload)
    games.push({ title, payload, data, original: data.slice(), preview: data.subarray(0, header(data).offset) })
  }
  const headers = () => games.map(g => g.preview)
  async function playAll(code) {
    const session = await login(code)
    for (const { title, payload, data, original, preview } of games) {
      assert.deepEqual(data, original)
      const card = await openPreview(session, preview)
      assert.equal(card.title, title)
      assert.deepEqual(new Uint8Array(await openGame(session, card, data.subarray(preview.length))), payload)
    }
  }

  const first = await updateKey(owner, { action: 'add', label: 'First' })
  await addGame('One')
  await addGame('Two')
  const guestCode = await updateKey(owner, { action: 'add', label: 'Second' })
  const guest = await login(guestCode)
  assert.equal(await openPreview(guest, games[0].preview), null)
  await assert.rejects(grantLibrary(guest, headers()))
  await grantLibrary(owner, headers())
  await addGame('Three')
  await playAll(guestCode)

  const id = guest.id
  await updateKey(owner, { action: 'disable', id })
  await assert.rejects(login(guestCode))
  await addGame('Four')
  await updateKey(owner, { action: 'enable', id })
  await grantLibrary(owner, headers())
  await playAll(guestCode)
  const replacement = await updateKey(owner, { action: 'change', id })
  await grantLibrary(owner, headers())
  await assert.rejects(login(guestCode))
  for (const code of [replacement, first, privateCode]) {
    assert.equal(JSON.stringify(directory).includes(code), false)
    await playAll(code)
  }
})
