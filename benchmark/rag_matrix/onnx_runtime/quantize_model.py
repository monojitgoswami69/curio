"""Convert the cached FP16 E5 export to FP32, then dynamic weight-only INT8."""
import os
import onnx
from onnx import TensorProto, numpy_helper
from onnxruntime.quantization import QuantType, quantize_dynamic

source = os.environ.get("SOURCE_MODEL", "/input/model_O4.onnx")
out_dir = os.environ.get("OUT_DIR", "/out")
fp32_path = os.path.join(out_dir, "model_O4_fp32.onnx")
int8_path = os.path.join(out_dir, "model_O4_int8.onnx")
model = onnx.load(source)

def cast_tensor(tensor):
    if tensor.data_type == TensorProto.FLOAT16:
        converted = numpy_helper.from_array(numpy_helper.to_array(tensor).astype("float32"), tensor.name)
        tensor.CopyFrom(converted)

def cast_type(type_proto):
    if type_proto.HasField("tensor_type") and type_proto.tensor_type.elem_type == TensorProto.FLOAT16:
        type_proto.tensor_type.elem_type = TensorProto.FLOAT
    elif type_proto.HasField("sequence_type"):
        cast_type(type_proto.sequence_type.elem_type)
    elif type_proto.HasField("optional_type"):
        cast_type(type_proto.optional_type.elem_type)
    elif type_proto.HasField("map_type"):
        cast_type(type_proto.map_type.value_type)

def cast_graph(graph):
    for tensor in graph.initializer:
        cast_tensor(tensor)
    for value in (*graph.input, *graph.output, *graph.value_info):
        cast_type(value.type)
    for sparse in graph.sparse_initializer:
        cast_tensor(sparse.values)
    for node in graph.node:
        if node.op_type == "Cast":
            for attr in node.attribute:
                if attr.name == "to" and attr.i == TensorProto.FLOAT16:
                    attr.i = TensorProto.FLOAT
        for attr in node.attribute:
            if attr.type == onnx.AttributeProto.TENSOR:
                cast_tensor(attr.t)
            elif attr.type == onnx.AttributeProto.TENSORS:
                for tensor in attr.tensors: cast_tensor(tensor)
            elif attr.type == onnx.AttributeProto.GRAPH:
                cast_graph(attr.g)
            elif attr.type == onnx.AttributeProto.GRAPHS:
                for nested in attr.graphs: cast_graph(nested)

cast_graph(model.graph)
onnx.save(model, fp32_path)
quantize_dynamic(fp32_path, int8_path, weight_type=QuantType.QInt8,
                 op_types_to_quantize=["MatMul"])
print(f"saved float32 copy: {fp32_path}")
print(f"saved dynamic-int8 copy: {int8_path}")
