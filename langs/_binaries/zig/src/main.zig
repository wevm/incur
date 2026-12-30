const std = @import("std");
const incur = @import("incur");

/// The Zig CLI of the binary conformance test.
const Frog = union(enum) {
    jump: struct {
        pad: []const u8,
        high: ?bool = null,

        pub const incur = .{ .fields = .{
            .pad = .{ .arg = true, .description = "Lily pad to reach" },
            .high = .{ .alias = 'H', .description = "Jump higher" },
        } };
    },
    sink,

    pub const incur = .{
        .name = "frog",
        .version = "1.2.3",
        .description = "Jumps between lily pads.",
        .fields = .{
            .jump = .{ .description = "Jump to a lily pad" },
            .sink = .{ .description = "Sink a lily pad" },
        },
    };
};

fn run(c: *incur.Context(.{}), command: Frog) !incur.Outcome {
    return switch (command) {
        .jump => |jump| c.ok(.{ .pad = jump.pad, .height = @as(u32, if (jump.high orelse false) 9 else 3) }),
        .sink => c.fail(.{
            .code = "SUNK",
            .message = "The lily pad sank",
            .hint = "Try another one.",
            .exit_code = 3,
        }),
    };
}

pub fn main(init: std.process.Init) !void {
    try incur.serve(Frog, init, run);
}
