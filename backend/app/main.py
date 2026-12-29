from fastapi import FastAPI, Request
from fastapi.exception_handlers import request_validation_exception_handler
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from app.agent_api import router as agent_router
from app.dispatch_api import router as dispatch_router
from app.linear import LinearError
from app.linear_api import linear_exception_handler
from app.linear_api import router as linear_router
from app.settings import get_settings


def create_app() -> FastAPI:
    settings = get_settings()
    app = FastAPI(title="sekai list API", version="0.1.0")
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.allowed_origins,
        allow_methods=["*"],
        allow_headers=["*"],
    )
    app.add_exception_handler(LinearError, linear_exception_handler)

    async def sanitized_validation_handler(
        request: Request, exc: Exception
    ) -> JSONResponse:
        # A login payload contains a secret. Never echo its input back through
        # FastAPI's default validation errors, even when the body shape is bad.
        if request.url.path in {
            f"/api/v1/linear/{action}" for action in ("login", "register", "rebind")
        }:
            return JSONResponse(
                status_code=422,
                content={"detail": "Invalid login request."},
            )
        assert isinstance(exc, RequestValidationError)
        return await request_validation_exception_handler(request, exc)

    app.add_exception_handler(RequestValidationError, sanitized_validation_handler)

    @app.get("/healthz", tags=["system"])
    def healthz() -> dict[str, str]:
        return {"status": "ok"}

    app.include_router(dispatch_router)
    app.include_router(linear_router)
    app.include_router(agent_router)
    return app


app = create_app()
