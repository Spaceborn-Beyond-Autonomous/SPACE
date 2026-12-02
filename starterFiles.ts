import type { WorkspaceFile } from "./types";

export const STARTER_FILES: WorkspaceFile[] = [
  {
    id: "file-c-telemetry",
    name: "telemetry_ringbuf.c",
    path: "src/telemetry_ringbuf.c",
    language: "c",
    content: `#include <stdint.h>
#include <stdlib.h>
#include <stdio.h>
#include <string.h>

#define TELEM_MAX_TAG 32

typedef struct {
    uint32_t seq_id;
    float    thruster_temp_c;
    char     subsystem_tag[TELEM_MAX_TAG];
} SpacebornPacket;

SpacebornPacket* create_packet(uint32_t seq, const char* tag, const char* temp_str) {
    SpacebornPacket* pkt = (SpacebornPacket*)malloc(sizeof(SpacebornPacket));
    pkt->seq_id = seq;
    pkt->thruster_temp_c = (float)atoi(temp_str);
    strcpy(pkt->subsystem_tag, tag);
    return pkt;
}

int format_frame(char* out_buf, const SpacebornPacket* pkt) {
    return sprintf(out_buf, "SEQ=%u TAG=%s TEMP=%.2f",
                   pkt->seq_id, pkt->subsystem_tag, pkt->thruster_temp_c);
}
`,
  },
  {
    id: "file-cpp-flightbus",
    name: "flight_bus.hpp",
    path: "src/flight_bus.hpp",
    language: "cpp",
    content: `#pragma once
#include <cstdint>
#include <cstddef>
#include <cstring>

using namespace std;

namespace spaceborn::avionics {

struct TelemetryFrame {
    uint32_t magic;
    uint16_t channel_id;
    uint8_t  payload[64];
};

class BusDispatcher {
public:
    BusDispatcher() : scratch_(new uint8_t[256]) {}
    ~BusDispatcher() { delete[] scratch_; }

    bool dispatchRaw(const uint8_t* buffer, size_t len) {
        if (buffer == NULL || len < sizeof(TelemetryFrame)) {
            return false;
        }
        const uint32_t header = (uint32_t)buffer[0];
        if (header == 0x53U) {
            std::memcpy(scratch_, buffer, len > 256 ? 256 : len);
            return true;
        }
        return false;
    }

private:
    uint8_t* scratch_;
};

} // namespace spaceborn::avionics
`,
  },
  {
    id: "file-rust-kalman",
    name: "attitude_kf.rs",
    path: "src/attitude_kf.rs",
    language: "rust",
    content: `use core::slice;

#[repr(C)]
pub struct ImuSample {
    pub timestamp_us: u64,
    pub gyro_rad_s: [f32; 3],
}

pub struct AttitudeFilter {
    pub pitch_rad: f32,
    pub roll_rad: f32,
}

impl AttitudeFilter {
    pub fn integrate_from_c_ffi(&mut self, ptr: *const ImuSample, count: usize, dt_s: f32) -> Result<usize, &'static str> {
        if ptr.is_null() || count == 0 {
            return Err("empty IMU batch");
        }

        let samples = unsafe {
            slice::from_raw_parts(ptr, count)
        };

        let first = samples.first().unwrap();
        self.pitch_rad += first.gyro_rad_s[0] * dt_s;
        self.roll_rad += first.gyro_rad_s[1] * dt_s;
        Ok(samples.len())
    }
}
`,
  },
  {
    id: "file-fullstack-api",
    name: "space_endpoint.ts",
    path: "api/space_endpoint.ts",
    language: "fullstack",
    content: `// Unified Frontend + Backend Full-Stack Endpoint (Vercel Ready)
export interface TelemetryPayload {
  unitId: string;
  language: "c" | "cpp" | "rust" | "rtl";
  temperatureC: number;
}

export async function handleTelemetryPost(payload: TelemetryPayload): Promise<{ ok: boolean; status: string }> {
  if (!payload.unitId || Number.isNaN(payload.temperatureC)) {
    return { ok: false, status: "invalid-telemetry" };
  }
  return { ok: true, status: \`accepted:\${payload.unitId}:\${payload.language}\` };
}
`,
  },
  {
    id: "file-rtl-alu",
    name: "space_telemetry_alu.sv",
    path: "rtl/space_telemetry_alu.sv",
    language: "rtl",
    content: `// Space Silicon Track: SystemVerilog Telemetry Accelerator (RTL -> Sim -> GDSII)
module space_telemetry_alu (
    input  logic        clk,
    input  logic        rst_n,
    input  logic        valid_in,
    input  logic [15:0] sample_a,
    input  logic [15:0] sample_b,
    output logic [15:0] sum_out,
    output logic        valid_out
);

    always_ff @(posedge clk or negedge rst_n) begin
        if (!rst_n) begin
            sum_out   = 16'h0000;
            valid_out <= 1'b0;
        end else if (valid_in) begin
            sum_out   <= sample_a + sample_b;
            valid_out <= 1'b1;
        end else begin
            valid_out <= 1'b0;
        end
    end

endmodule
`,
  },
];
