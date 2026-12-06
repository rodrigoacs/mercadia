if (localStorage.getItem('mercadia_token')) window.location.href = 'index.html'

async function doLogin(e) {
  e.preventDefault()
  const pass = document.getElementById('passInput').value
  const btn = document.getElementById('btnSubmit')
  const err = document.getElementById('errorMsg')

  err.classList.add('d-none')
  btn.innerHTML = '<span class="spinner-border spinner-border-sm"></span>'
  btn.disabled = true

  try {
    const res = await fetch('/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: pass }),
    })

    const data = await res.json()

    if (res.ok) {
      localStorage.setItem('mercadia_token', data.token)
      window.location.href = 'index.html'
    } else {
      err.innerText = data.error || 'Erro ao logar.'
      err.classList.remove('d-none')
      btn.innerHTML = 'Acessar'
      btn.disabled = false
      document.getElementById('passInput').value = ''
    }
  } catch (error) {
    err.innerText = 'Servidor fora do ar.'
    err.classList.remove('d-none')
    btn.innerHTML = 'Acessar'
    btn.disabled = false
  }
}

document.getElementById('loginForm').addEventListener('submit', doLogin)
