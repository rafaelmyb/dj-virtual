import base64
import stat
import pytest
from api.youtube_session import prepare_cookie_file


def encode(text):
    return base64.b64encode(text.encode()).decode()


def test_no_session_is_optional():
    assert prepare_cookie_file(None) is None


def test_cookie_file_is_private_and_contains_only_supplied_youtube_session():
    text = '# Netscape HTTP Cookie File\n#HttpOnly_.youtube.com\tTRUE\t/\tTRUE\t0\tFAKE_TEST_COOKIE\tfake-test-value\n'
    path = prepare_cookie_file(encode(text))
    try:
        assert stat.S_IMODE(path.stat().st_mode) == 0o600
        assert 'FAKE_TEST_COOKIE' in path.read_text()
    finally:
        path.unlink()


@pytest.mark.parametrize('text', [
    'not a cookie export',
    '# Netscape HTTP Cookie File\n.google.com\tTRUE\t/\tTRUE\t0\tFAKE\tfake\n',
    '# Netscape HTTP Cookie File\n.youtube.com.evil.test\tTRUE\t/\tTRUE\t0\tFAKE\tfake\n',
    '# Netscape HTTP Cookie File\n',
])
def test_rejects_invalid_exports_and_unrelated_accounts(text):
    with pytest.raises(ValueError):
        prepare_cookie_file(encode(text))
