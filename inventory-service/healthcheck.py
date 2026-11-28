import grpc

import inventory_pb2
import inventory_pb2_grpc

with grpc.insecure_channel("127.0.0.1:50051") as channel:
    stub = inventory_pb2_grpc.InventoryServiceStub(channel)
    try:
        stub.GetStock(inventory_pb2.GetStockRequest(product_id="healthcheck"), timeout=2)
    except grpc.RpcError as error:
        if error.code() != grpc.StatusCode.NOT_FOUND:
            raise
