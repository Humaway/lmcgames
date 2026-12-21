import { test } from 'node:test'
import assert from 'node:assert/strict'
import { issue, signIn, listKeys, updateKey, pack, header, openPreview, openGame } from '../web/library.js'

// Every key and byte in these tests is created in memory.
const encode = text => new TextEncoder().encode(text)
const info = { title: 'Synthetic title marker', description: 'Private description marker', genre: 'Test', featured: true }
const artwork = encode('Synthetic cover marker')
const payload = encode('Synthetic game payload marker')
const makePackage = session => pack(session, info, artwork, payload)

async function fixture() {
  const { publicKey, privateCode } = await issue()
  const directory = { version: crypto.randomUUID(), members: [{ id: 'owner', label: 'Owner', active: true, publicKey }] }
  const owner = await signIn(directory, privateCode)
  const guestCode = await updateKey(owner, { action: 'add', label: 'Testers' })
  const guest = await signIn(directory, guestCode)
  return { owner, guest, directory, privateCode, guestCode }
}

test('Only private access codes sign in, and the directory contains public fields only', async () => {
  const { owner, guest, directory, privateCode, guestCode } = await fixture()
  assert.equal(owner.isOwner, true)
  assert.equal(guest.isOwner, false)
  const publicData = JSON.stringify(directory)
  for (const code of [privateCode, guestCode]) assert.equal(publicData.includes(code), false)
  for (const member of directory.members) {
    assert.deepEqual(Object.keys(member).sort(), ['active', 'id', 'label', 'publicKey'])
    await assert.rejects(signIn(directory, member.publicKey))
  }
  await assert.rejects(signIn(directory, (await issue()).privateCode))
  assert.equal((await signIn(JSON.parse(publicData), guestCode)).id, guest.id)
  assert.throws(() => listKeys(guest), /Owner access/)
  await assert.rejects(updateKey(guest, { action: 'add', label: 'Other' }), /Owner access/)
  await assert.rejects(makePackage(guest), /Owner access/)
})

test('Owner can disable, re-enable, replace and remove a guest without revealing the old code', async () => {
  const { owner, guest, guestCode, directory } = await fixture()
  const id = guest.id
  const version = directory.version
  await updateKey(owner, { action: 'disable', id })
  assert.notEqual(directory.version, version)
  await assert.rejects(signIn(directory, guestCode))
  const restricted = await makePackage(owner)
  assert.equal(await openPreview(guest, restricted), null)
  await updateKey(owner, { action: 'enable', id })
  assert.equal((await signIn(directory, guestCode)).id, id)
  const replacement = await updateKey(owner, { action: 'change', id })
  await assert.rejects(signIn(directory, guestCode))
  const renewed = await signIn(directory, replacement)
  const release = await makePackage(owner)
  await assert.rejects(openPreview(guest, release))
  assert.equal((await openPreview(renewed, release)).title, info.title)
  await updateKey(owner, { action: 'remove', id })
  await assert.rejects(signIn(directory, replacement))
  assert.equal(listKeys(owner).length, 1)
})

test('Owner cannot be disabled or removed, and changing the owner requires the current owner code', async () => {
  const { owner, privateCode, guestCode, directory } = await fixture()
  for (const action of ['disable', 'remove']) await assert.rejects(updateKey(owner, { action, id: 'owner' }))
  const change = current => updateKey(owner, { action: 'change', id: 'owner', current })
  await assert.rejects(change(guestCode))
  const next = await change(privateCode)
  await assert.rejects(signIn(directory, privateCode))
  assert.equal((await signIn(directory, next)).isOwner, true)
  assert.equal(JSON.stringify(directory).includes(next), false)
})

test('Enabled recipients can open an encrypted preview range and recover exact game bytes', async () => {
  const { owner, guest, privateCode, guestCode } = await fixture()
  const data = await makePackage(owner)
  for (const marker of [info.title, info.description, artwork, payload, privateCode, guestCode]) {
    assert.equal(Buffer.from(data).includes(marker), false)
  }
  const { offset } = header(data.subarray(0, 8))
  const preview = data.subarray(0, offset)
  const content = data.subarray(offset)
  for (const member of [owner, guest]) {
    const card = await openPreview(member, preview)
    assert.equal(card.title, info.title)
    assert.equal(card.description, info.description)
    assert.deepEqual(card.cover, artwork)
    assert.deepEqual(new Uint8Array(await openGame(member, card, content)), payload)
  }
  const outsider = await fixture()
  assert.equal(await openPreview(outsider.guest, preview), null)
  await assert.rejects(openPreview(outsider.owner, preview))
  const card = await openPreview(owner, preview)
  const corrupted = content.slice()
  corrupted[0] ^= 1
  await assert.rejects(openGame(owner, card, corrupted))
  await assert.rejects(openGame(null, card, content))
})
