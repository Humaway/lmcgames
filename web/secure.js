// Keep links typed without a scheme on the secure origin.
if (location.protocol === 'http:' && /^(www\.)?lmcgames\.com$/i.test(location.hostname)) {
  location.replace('https://lmcgames.com/')
}
