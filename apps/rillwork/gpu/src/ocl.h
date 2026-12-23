/* The part of OpenCL 1.2 that Millrace uses, declared from the public specification and looked up at run time: no headers or import library needed. */
#ifndef MR_OCL_H
#define MR_OCL_H
#include <stddef.h>
#include <stdint.h>
typedef int32_t cl_int;
typedef uint32_t cl_uint;
typedef uint64_t cl_ulong;
typedef cl_uint cl_bool;
typedef cl_ulong cl_bitfield;
typedef struct ocl_platform *cl_platform_id;
typedef struct ocl_device *cl_device_id;
typedef struct ocl_context *cl_context;
typedef struct ocl_queue *cl_command_queue;
typedef struct ocl_mem *cl_mem;
typedef struct ocl_program *cl_program;
typedef struct ocl_kernel *cl_kernel;
typedef struct ocl_event *cl_event;
#if defined(_WIN32) && !defined(_WIN64)
#define CL_CALL __stdcall
#else
#define CL_CALL
#endif
enum {
  CL_SUCCESS = 0,
  CL_DEVICE_NOT_AVAILABLE = -2,
  CL_MEM_OBJECT_ALLOCATION_FAILURE = -4,
  CL_OUT_OF_RESOURCES = -5,
  CL_OUT_OF_HOST_MEMORY = -6,
  CL_BUILD_PROGRAM_FAILURE = -11
};
#define CL_PLATFORM_NAME 0x0902
#define CL_PLATFORM_VENDOR 0x0903
#define CL_DEVICE_TYPE_CPU 2ull
#define CL_DEVICE_TYPE_GPU 4ull
#define CL_DEVICE_TYPE_ALL 0xFFFFFFFFull
#define CL_DEVICE_TYPE 0x1000
#define CL_DEVICE_VENDOR_ID 0x1001
#define CL_DEVICE_MAX_COMPUTE_UNITS 0x1002
#define CL_DEVICE_MAX_WORK_GROUP_SIZE 0x1004
#define CL_DEVICE_MAX_WORK_ITEM_SIZES 0x1005
#define CL_DEVICE_MAX_MEM_ALLOC_SIZE 0x1010
#define CL_DEVICE_GLOBAL_MEM_SIZE 0x101F
#define CL_DEVICE_LOCAL_MEM_SIZE 0x1023
#define CL_DEVICE_AVAILABLE 0x1027
#define CL_DEVICE_COMPILER_AVAILABLE 0x1028
#define CL_DEVICE_NAME 0x102B
#define CL_DEVICE_VENDOR 0x102C
#define CL_DRIVER_VERSION 0x102D
#define CL_DEVICE_VERSION 0x102F
#define CL_DEVICE_EXTENSIONS 0x1030
#define CL_DEVICE_DOUBLE_FP_CONFIG 0x1032
#define CL_DEVICE_HOST_UNIFIED_MEMORY 0x1035
#define CL_DEVICE_OPENCL_C_VERSION 0x103D
#define CL_DEVICE_PARTITION_BY_COUNTS 0x1087
#define CL_DEVICE_PARTITION_BY_COUNTS_LIST_END 0x0
#define CL_DEVICE_BOARD_NAME_AMD 0x4038
#define CL_DEVICE_UUID_KHR 0x106A
#define CL_MEM_READ_WRITE 1ull
#define CL_MEM_ALLOC_HOST_PTR 16ull
#define CL_MAP_READ 1ull
#define CL_MAP_WRITE 2ull
#define CL_MAP_WRITE_INVALIDATE_REGION 4ull
#define CL_PROGRAM_BUILD_LOG 0x1183
#define CL_KERNEL_WORK_GROUP_SIZE 0x11B0
#define CL_FALSE 0u
#define CL_TRUE 1u
#define OCL_FUNCS(F) \
  F(cl_int, clGetPlatformIDs, (cl_uint, cl_platform_id *, cl_uint *)) \
  F(cl_int, clGetPlatformInfo, (cl_platform_id, cl_uint, size_t, void *, size_t *)) \
  F(cl_int, clGetDeviceIDs, (cl_platform_id, cl_bitfield, cl_uint, cl_device_id *, cl_uint *)) \
  F(cl_int, clGetDeviceInfo, (cl_device_id, cl_uint, size_t, void *, size_t *)) \
  F(cl_int, clCreateSubDevices, (cl_device_id, const intptr_t *, cl_uint, cl_device_id *, cl_uint *)) \
  F(cl_context, clCreateContext, (const intptr_t *, cl_uint, const cl_device_id *, void (CL_CALL *)(const char *, const void *, size_t, void *), void *, cl_int *)) \
  F(cl_int, clReleaseContext, (cl_context)) \
  F(cl_command_queue, clCreateCommandQueue, (cl_context, cl_device_id, cl_bitfield, cl_int *)) \
  F(cl_int, clReleaseCommandQueue, (cl_command_queue)) \
  F(cl_mem, clCreateBuffer, (cl_context, cl_bitfield, size_t, void *, cl_int *)) \
  F(cl_int, clReleaseMemObject, (cl_mem)) \
  F(cl_program, clCreateProgramWithSource, (cl_context, cl_uint, const char **, const size_t *, cl_int *)) \
  F(cl_int, clBuildProgram, (cl_program, cl_uint, const cl_device_id *, const char *, void (CL_CALL *)(cl_program, void *), void *)) \
  F(cl_int, clGetProgramBuildInfo, (cl_program, cl_device_id, cl_uint, size_t, void *, size_t *)) \
  F(cl_int, clReleaseProgram, (cl_program)) \
  F(cl_kernel, clCreateKernel, (cl_program, const char *, cl_int *)) \
  F(cl_int, clReleaseKernel, (cl_kernel)) \
  F(cl_int, clSetKernelArg, (cl_kernel, cl_uint, size_t, const void *)) \
  F(cl_int, clGetKernelWorkGroupInfo, (cl_kernel, cl_device_id, cl_uint, size_t, void *, size_t *)) \
  F(cl_int, clEnqueueNDRangeKernel, (cl_command_queue, cl_kernel, cl_uint, const size_t *, const size_t *, const size_t *, cl_uint, const cl_event *, cl_event *)) \
  F(cl_int, clEnqueueReadBuffer, (cl_command_queue, cl_mem, cl_bool, size_t, size_t, void *, cl_uint, const cl_event *, cl_event *)) \
  F(cl_int, clEnqueueWriteBuffer, (cl_command_queue, cl_mem, cl_bool, size_t, size_t, const void *, cl_uint, const cl_event *, cl_event *)) \
  F(cl_int, clEnqueueCopyBuffer, (cl_command_queue, cl_mem, cl_mem, size_t, size_t, size_t, cl_uint, const cl_event *, cl_event *)) \
  F(void *, clEnqueueMapBuffer, (cl_command_queue, cl_mem, cl_bool, cl_bitfield, size_t, size_t, cl_uint, const cl_event *, cl_event *, cl_int *)) \
  F(cl_int, clEnqueueUnmapMemObject, (cl_command_queue, cl_mem, void *, cl_uint, const cl_event *, cl_event *)) \
  F(cl_int, clFlush, (cl_command_queue)) \
  F(cl_int, clFinish, (cl_command_queue))
#ifndef OCL_EXTERN
#define OCL_EXTERN(N) extern N##_fn N;
#endif
#define OCL_DECL(R, N, A) typedef R(CL_CALL *N##_fn) A; OCL_EXTERN(N)
OCL_FUNCS(OCL_DECL)
int ocl_load(const char *path, char *err, size_t len); /* 0 when ready */
#endif
