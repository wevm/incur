const std = @import("std");

pub fn build(b: *std.Build) void {
    const target = b.standardTargetOptions(.{});
    const optimize = b.standardOptimizeOption(.{});
    const incur = b.dependency("incur", .{ .target = target, .optimize = optimize });

    b.installArtifact(b.addExecutable(.{
        .name = "frog",
        .root_module = b.createModule(.{
            .root_source_file = b.path("src/main.zig"),
            .target = target,
            .optimize = optimize,
            .strip = optimize != .debug,
            .imports = &.{.{ .name = "incur", .module = incur.module("incur") }},
        }),
    }));
}
