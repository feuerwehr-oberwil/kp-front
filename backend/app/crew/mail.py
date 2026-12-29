"""Sending the invitation by e-mail: the one place a station's mail way is plugged in.

KP Front has no way to send mail, so ``available`` is False and the links go back to the operator,
who passes them on or shows the QR code. A mail way fills in these two functions.
"""


def available() -> bool:
    return False


async def send_invite(to: str, url: str) -> bool:
    """Send one personal link. True = the mail way took it. Never log ``to`` or ``url``."""
    raise NotImplementedError
