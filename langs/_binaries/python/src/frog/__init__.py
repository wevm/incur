"""The Python CLI of the binary conformance test."""

from typing import Annotated

import incur


class Jump(incur.Command):
    """Jump to a lily pad"""

    pad: Annotated[str, incur.arg("Lily pad to reach")]
    high: Annotated[bool | None, incur.field("Jump higher", alias="H")] = None


class Sink(incur.Command):
    """Sink a lily pad"""


class Frog(incur.Group[Jump | Sink], name="frog", version="1.2.3"):
    """Jumps between lily pads."""


def run(command: Jump | Sink, _: incur.Context) -> object:
    """Runs a command."""
    match command:
        case Jump():
            return {"pad": command.pad, "height": 9 if command.high else 3}
        case Sink():
            raise incur.Error("SUNK", "The lily pad sank", hint="Try another one.", exit_code=3)


def main() -> None:
    """Serves the CLI."""
    Frog.serve(run)
