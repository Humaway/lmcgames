// Read only the head. Detached template contents are inert and never enter the page.
async function gameInfo(file) {
  const head = (await file.slice(0, 4 * 1024 ** 2).text()).split(/<\/head\s*>|<body\b/i)[0]
  const doc = document.implementation.createHTMLDocument('')
  const template = doc.createElement('template')
  template.innerHTML = head
  const meta = new Map()
  for (const element of template.content.querySelectorAll('meta')) {
    const key = element.getAttribute('property') || element.getAttribute('name') || ''
    meta.set(key.toLowerCase(), element.content.trim())
  }
  const title = template.content.querySelector('title')?.textContent.trim() ||
    meta.get('og:title') || file.name.replace(/\.html?$/i, '').replace(/[-_]+/g, ' ')
  return {
    title: title.slice(0, 120),
    description: (meta.get('description') || meta.get('og:description') || '').slice(0, 500),
    genre: (meta.get('genre') || '').slice(0, 48),
    image: meta.get('og:image') || meta.get('twitter:image') || ''
  }
}

const embedded = /^data:image\/(?:png|jpeg|webp);base64,[a-zA-Z0-9+/=\r\n]+$/

async function coverBlob(file, data) {
  let source
  if (file) {
    if (!/\.(png|jpe?g|webp)$/i.test(file.name) || !file.size || file.size > 12 * 1024 ** 2)
      throw Error('Choose a JPG, PNG or WebP image up to 12 MB.')
    source = file
  } else if (embedded.test(data)) {
    try {
      const bytes = Uint8Array.from(atob(data.split(',')[1]), c => c.charCodeAt(0))
      source = new Blob([bytes])
    } catch { /* An invalid embedded cover falls back to the landscape. */ }
  }
  if (!source) {
    const response = await fetch('./assets/valley-small.webp')
    if (!response.ok) throw Error('Choose an image to use as the cover.')
    source = await response.blob()
  }
  let picture
  try {
    picture = await createImageBitmap(source)
  } catch {
    if (!file && embedded.test(data)) return coverBlob(null, '')
    throw Error('Could not read this cover. Choose a different image.')
  }
  const canvas = document.createElement('canvas')
  canvas.width = 480
  canvas.height = 270
  try {
    const ctx = canvas.getContext('2d')
    const scale = Math.max(480 / picture.width, 270 / picture.height)
    const w = scale * picture.width, h = scale * picture.height
    ctx.fillStyle = '#101c39'
    ctx.fillRect(0, 0, 480, 270)
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(picture, (480 - w) / 2, (270 - h) / 2, w, h)
  } finally { picture.close() }
  let result
  for (const quality of [0.83, 0.7, 0.56, 0.42, 0.32]) {
    result = await new Promise(resolve => canvas.toBlob(resolve, 'image/webp', quality))
    if (!result || result.type !== 'image/webp') throw Error('Use a browser with WebP export support.')
    if (result.size <= 40 * 1024) break
  }
  return result
}

export function installPackager({ packageGame, toast, preview }) {
  const dialog = document.createElement('dialog')
  dialog.id = 'packageDialog'
  dialog.className = 'panel modal'
  dialog.setAttribute('aria-labelledby', 'packageTitle')
  dialog.innerHTML = [
    '<div class="sectionHead"><h2 id="packageTitle">Prepare a game</h2>',
    '<button class="bare" aria-label="Close" id="packClose"><svg class="i" aria-hidden="true"><use href="#i-close"/></svg></button></div>',
    '<p class="muted">Choose a self-contained HTML game. Encryption happens on this device.</p>',
    '<input hidden id="packSource" type="file" accept=".html,.htm,text/html">',
    '<button id="packSelect" class="secondary"><svg class="i" aria-hidden="true"><use href="#i-preview"/></svg>',
    '<span id="packName">Choose or drop an HTML file</span></button>',
    '<div id="packFields" hidden>',
    '<div class="packCover"><img alt="Game cover preview" width="480" height="270" id="packArt">',
    '<div><input id="packImage" hidden type="file" accept=".png,.jpg,.jpeg,.webp">',
    '<button class="secondary" id="packChange">Change cover</button>',
    '<small id="packSize" role="status"></small></div></div>',
    '<label>Game title<input id="packLabel" maxlength="120" autocomplete="off"></label>',
    '<label>Description<textarea id="packDescription" rows="2" maxlength="500" placeholder="What does the player do?"></textarea></label>',
    '<label>Genre<input id="packGenre" maxlength="48" placeholder="e.g. Puzzle" autocomplete="off"></label>',
    '<label class="packCheck"><input type="checkbox" id="packFeature">Feature on the homepage</label>',
    '<div class="packActions"><button class="secondary" id="packTest">Preview</button>',
    '<button class="primary" id="packExport">Encrypt &amp; download</button></div></div>',
    '<p id="packError" role="alert" class="notice" hidden></p>',
    '<p id="packSuccess" role="status" hidden>Upload only the downloaded <strong>.lmc</strong> file to <code>games/</code>. Never upload the original HTML or artwork.</p>'
  ].join('')
  document.body.append(dialog)
  const get = id => dialog.querySelector('#pack' + id)
  const select = get('Select'), source = get('Source'), image = get('Image'), download = get('Export')
  let version = 0, artURL, file, cover, busy = false
  const report = (text = '') => {
    get('Error').hidden = !text
    get('Error').textContent = text
    get('Success').hidden = true
  }
  function clearArt() {
    if (artURL) URL.revokeObjectURL(artURL)
    artURL = null
    get('Art').removeAttribute('src')
    get('Art').hidden = true
    cover = null
  }
  function controls() {
    for (const btn of [get('Close'), get('Test'), get('Change'), select]) btn.disabled = busy
    download.disabled = busy || !cover || !file
    download.textContent = busy ? 'Encrypting…' : 'Encrypt & download'
    for (const input of dialog.querySelectorAll('textarea,input')) input.disabled = busy
  }
  function reset() {
    version++
    file = null
    clearArt()
    busy = false
    for (const input of dialog.querySelectorAll('input,textarea')) input.value = ''
    get('Feature').checked = false
    get('Name').textContent = 'Choose or drop an HTML file'
    get('Fields').hidden = true
    controls()
    report()
  }
  async function setCover(file, data) {
    const turn = ++version
    report()
    clearArt()
    controls()
    get('Size').textContent = 'Preparing cover…'
    try {
      const blob = await coverBlob(file, data)
      if (turn !== version) return
      cover = blob
      artURL = URL.createObjectURL(blob)
      get('Art').src = artURL
      get('Art').hidden = false
      get('Size').textContent = '480 × 270 · ' + Math.ceil(blob.size / 1024) + ' KB'
    } catch (error) {
      if (turn !== version) return
      report(error.message)
      get('Size').textContent = 'JPG, PNG or WebP'
    } finally { controls() }
  }
  async function readGame(chosen) {
    if (!chosen || busy) return
    reset()
    if (!/\.html?$/i.test(chosen.name) || !chosen.size || chosen.size > 24 * 1024 ** 2)
      return report('Choose an HTML file up to 24 MB.')
    const turn = version
    try {
      const info = await gameInfo(chosen)
      if (turn !== version) return
      file = chosen
      get('Name').textContent = file.name
      get('Fields').hidden = false
      get('Label').value = info.title
      get('Description').value = info.description
      get('Genre').value = info.genre
      await setCover(null, info.image)
    } catch { if (turn === version) report('Unable to read this file. Try a different game.') }
  }
  source.onchange = () => readGame(source.files[0])
  image.onchange = () => {
    if (image.files[0]) setCover(image.files[0], '')
    image.value = ''
  }
  select.onclick = () => source.click()
  for (const event of ['dragover', 'dragleave', 'drop']) {
    select.addEventListener(event, e => {
      e.preventDefault()
      select.classList.toggle('over', event === 'dragover')
      if (event === 'drop') readGame(e.dataTransfer.files[0])
    })
  }
  get('Change').onclick = () => image.click()
  get('Close').onclick = () => dialog.close()
  get('Test').onclick = () => {
    const selected = file
    dialog.close()
    preview(selected)
  }
  dialog.addEventListener('input', () => report())
  dialog.addEventListener('cancel', e => { if (busy) e.preventDefault() })
  dialog.onclose = reset
  download.onclick = async () => {
    if (!file || !cover || busy) return
    const title = get('Label').value.trim()
    if (!title) return report('Enter a title for this game.')
    const description = get('Description').value.trim()
    const genre = get('Genre').value.trim() || 'Other'
    const featured = get('Feature').checked
    const turn = version
    busy = true
    report()
    controls()
    try {
      await packageGame({file, title, description, genre, featured, cover})
      if (turn !== version) return
      get('Success').hidden = false
      get('Success').scrollIntoView({block: 'nearest'})
    } catch (error) {
      if (turn === version) report(error.message || 'Could not prepare this game. Try again.')
    } finally {
      busy = false
      controls()
    }
  }
  for (const button of document.querySelectorAll('#packageButton,#firstPackage')) {
    button.onclick = () => {
      reset()
      dialog.showModal()
      select.focus()
    }
  }
}
