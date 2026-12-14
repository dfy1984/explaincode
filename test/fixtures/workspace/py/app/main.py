from .service import greet


def run(name: str) -> str:
    message = greet(name)
    return message
