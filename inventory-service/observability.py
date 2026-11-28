import datetime
import json
import re
import time

import grpc


UUID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}", re.I)


def event(name, message, correlation_id=None, level="info", **fields):
    print(json.dumps({
        "timestamp": datetime.datetime.now(datetime.timezone.utc).isoformat().replace("+00:00", "Z"),
        "level": level,
        "service": "inventory",
        "instance": "inventory",
        "event": name,
        "message": message,
        "correlation_id": correlation_id,
        **fields,
    }, separators=(",", ":")), flush=True)


class InventoryObservation(grpc.ServerInterceptor):
    def intercept_service(self, continuation, details):
        handler = continuation(details)
        if handler is None or handler.unary_unary is None:
            return handler

        method = details.method.rsplit("/", 1)[-1]
        correlation_id = next(
            (value for key, value in (details.invocation_metadata or ())
             if key == "x-correlation-id" and isinstance(value, str) and UUID.fullmatch(value)),
            None,
        )

        def observed(request, context):
            if method == "GetStock" and request.product_id == "healthcheck" and correlation_id is None:
                return handler.unary_unary(request, context)

            started = time.monotonic()
            failed = False
            try:
                return handler.unary_unary(request, context)
            except Exception:
                failed = True
                if context.code() is None:
                    context.abort(grpc.StatusCode.INTERNAL, "Inventory operation failed")
                raise
            finally:
                status = context.code() or (grpc.StatusCode.UNKNOWN if failed else grpc.StatusCode.OK)
                fields = {
                    "rpc": method,
                    "grpc_code": status.value[0],
                    "duration_ms": round((time.monotonic() - started) * 1000, 3),
                }
                product = request.product_id
                if product.isascii() and product.isdecimal() and len(product) <= 18:
                    fields["product_id"] = int(product)
                event(
                    "inventory.rpc_completed" if status == grpc.StatusCode.OK else "inventory.rpc_failed",
                    "Inventory RPC completed." if status == grpc.StatusCode.OK else "Inventory RPC failed.",
                    correlation_id, "info" if status == grpc.StatusCode.OK else "warning", **fields,
                )

        return grpc.unary_unary_rpc_method_handler(
            observed,
            request_deserializer=handler.request_deserializer,
            response_serializer=handler.response_serializer,
        )
