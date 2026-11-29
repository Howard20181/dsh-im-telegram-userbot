"""Interactive MTProto login, driven from DSH instead of a terminal.

Telegram's user login is a conversation: a phone number, the code Telegram sends to that
account (or to another signed-in client), and possibly the two-step password. The daemon
holds that conversation, so the browser page it serves (`/login`) needs no Telegram
knowledge, and the profile's config never has to carry a verification code.

One login runs at a time. `state` moves idle → code_sent → (password_required) →
authorized, or → failed with a message the page shows verbatim.
"""

from __future__ import annotations

import logging
from typing import Any

from telethon.errors import (
    PhoneCodeExpiredError,
    PhoneCodeInvalidError,
    PhoneNumberInvalidError,
    SessionPasswordNeededError,
)

from .errors import ApiError, bad_request

log = logging.getLogger(__name__)


class LoginFlow:
    """The login conversation of one account, owned by the daemon."""

    def __init__(self, service: Any) -> None:
        self.service = service
        self.state = 'idle'
        self.phone = ''
        self.error = ''
        self._sent: Any = None

    def status(self) -> dict[str, Any]:
        """What the page shows: the state, the masked phone and the last error."""
        me = self.service.status().get('me')
        return {
            'state': 'authorized' if me is not None else self.state,
            'phoneMasked': _mask(self.phone),
            'error': self.error,
            'me': me,
        }

    def reset(self) -> None:
        """Forget the pending conversation (a new one can start)."""
        self.state = 'idle'
        self.phone = ''
        self.error = ''
        self._sent = None

    async def start(self, phone: str) -> dict[str, Any]:
        """Ask Telegram to send the login code to `phone`."""
        phone = phone.strip()
        if not phone.startswith('+') or len(phone) < 6:
            raise bad_request('phone must be in international form, for example +8613800000000')
        client = await self.service.login_client()
        if self.service.status().get('me') is not None:
            return self.status()
        self.reset()
        self.phone = phone
        try:
            self._sent = await client.send_code_request(phone)
        except PhoneNumberInvalidError as error:
            self.state = 'failed'
            self.error = '手机号无效'
            raise bad_request(self.error) from error
        except Exception as error:  # noqa: BLE001 - the page reports the platform's reason
            self.state = 'failed'
            self.error = f'{type(error).__name__}'
            raise ApiError(502, 'platform_error', self.error) from error
        self.state = 'code_sent'
        log.info('登录验证码已发送 phone=%s', _mask(phone))
        return self.status()

    async def submit_code(self, code: str) -> dict[str, Any]:
        """Complete the login with the code Telegram sent (or report that 2FA is needed)."""
        if self.state not in ('code_sent', 'password_required'):
            raise bad_request('没有等待验证码的登录')
        client = await self.service.login_client()
        code = ''.join(ch for ch in code if ch.isdigit())
        if not code:
            raise bad_request('验证码必须是数字')
        try:
            await client.sign_in(phone=self.phone, code=code,
                                  phone_code_hash=getattr(self._sent, 'phone_code_hash', None))
        except SessionPasswordNeededError:
            self.state = 'password_required'
            return self.status()
        except PhoneCodeInvalidError as error:
            self.error = '验证码不正确'
            raise bad_request(self.error) from error
        except PhoneCodeExpiredError as error:
            self.state = 'failed'
            self.error = '验证码已过期，请重新发送'
            raise bad_request(self.error) from error
        except Exception as error:  # noqa: BLE001
            self.state = 'failed'
            self.error = f'{type(error).__name__}'
            raise ApiError(502, 'platform_error', self.error) from error
        await self._finish()
        return self.status()

    async def submit_password(self, password: str) -> dict[str, Any]:
        """Complete the login with the two-step verification password."""
        if self.state != 'password_required':
            raise bad_request('当前登录不需要两步验证密码')
        client = await self.service.login_client()
        try:
            await client.sign_in(password=password)
        except Exception as error:  # noqa: BLE001 - a wrong password is a platform refusal
            self.state = 'password_required'
            self.error = '两步验证密码不正确'
            raise bad_request(self.error) from error
        await self._finish()
        return self.status()

    async def _finish(self) -> None:
        """Adopt the freshly authorized client as the live session."""
        client = await self.service.login_client()
        me = await client.get_me()
        if me is None:
            self.state = 'failed'
            self.error = '登录未完成：会话仍未授权'
            raise ApiError(502, 'platform_error', self.error)
        self.service.adopt_login(client, me)
        self.state = 'authorized'
        self.error = ''
        log.info('登录完成 id=%s username=%s', me.id, getattr(me, 'username', None) or '-')


def _mask(phone: str) -> str:
    """Show the country code and last two digits, which is what the page echoes back."""
    digits = ''.join(ch for ch in phone if ch.isdigit())
    if len(digits) < 5:
        return ''
    return f'+{digits[:-2][:3]}***{digits[-2:]}'
