"""Carrega uma sessão opcional de YouTube a partir de um segredo do servidor."""
import base64
import os
import tempfile
from pathlib import Path


def prepare_cookie_file(encoded):
    if not encoded:
        return None
    if len(encoded) > 60000:
        raise ValueError('O segredo de sessão do YouTube excede o tamanho permitido.')
    try:
        text = base64.b64decode(encoded, validate=True).decode('utf-8')
    except (ValueError, UnicodeError) as exc:
        raise ValueError('O segredo de sessão do YouTube deve conter cookies Netscape em base64.') from exc
    if not text.startswith(('# Netscape HTTP Cookie File', '# HTTP Cookie File')):
        raise ValueError('Formato de sessão do YouTube inválido.')
    lines = ['# Netscape HTTP Cookie File']
    for line in text.splitlines()[1:]:
        if not line.strip() or (line.startswith('#') and not line.startswith('#HttpOnly_')):
            continue
        fields = line.removeprefix('#HttpOnly_').split('\t')
        if len(fields) != 7:
            raise ValueError('Registro inválido na sessão do YouTube.')
        domain, flag, path, secure, expiry, name, value = fields
        host = domain.lstrip('.').lower()
        if host != 'youtube.com' and not host.endswith('.youtube.com'):
            raise ValueError('Exporte somente cookies do domínio youtube.com.')
        if flag not in ('TRUE', 'FALSE') or secure not in ('TRUE', 'FALSE') or not path.startswith('/') or (expiry and not expiry.isdigit()) or not name:
            raise ValueError('Registro inválido na sessão do YouTube.')
        lines.append(line)
    if len(lines) == 1:
        raise ValueError('Nenhum cookie do YouTube foi fornecido.')
    # Arquivo fora do código e do diretório público, com acesso só ao processo.
    fd, filename = tempfile.mkstemp(prefix='dj-youtube-', suffix='.txt')
    with os.fdopen(fd, 'w', encoding='utf-8') as output:
        output.write('\n'.join(lines) + '\n')
    return Path(filename)
