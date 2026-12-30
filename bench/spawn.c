// Runs a command once and prints `<first byte ns> <exit ns> <CPU ns> <peak RSS KiB> <exit code> <bytes>`.
//
// `ports.ts` measures through this small process because Linux carries a parent's peak memory over to
// a child it starts, so measuring from Node would report Node's memory for every port.
//
// Usage: spawn <stdin file> <stdout file> <command> [args...]
#define _GNU_SOURCE
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/resource.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

static long long now(void) {
  struct timespec t;
  clock_gettime(CLOCK_MONOTONIC, &t);
  return t.tv_sec * 1000000000LL + t.tv_nsec;
}

static void die(const char *what) {
  perror(what);
  exit(125);
}

int main(int argc, char **argv) {
  if (argc < 4) return 125;
  int in = open(argv[1], O_RDONLY | O_CLOEXEC), pipes[2];
  int out = open(argv[2], O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0644);
  if (in < 0 || out < 0 || pipe2(pipes, O_CLOEXEC) < 0) die("open");
  long long start = now(), first = 0, bytes = 0;
  pid_t pid = fork();
  if (pid < 0) die("fork");
  if (pid == 0) {
    if (dup2(in, 0) < 0 || dup2(pipes[1], 1) < 0) _exit(126);
    execvp(argv[3], argv + 3);
    _exit(127);
  }
  close(pipes[1]);
  static char buffer[1 << 16];
  for (ssize_t n; (n = read(pipes[0], buffer, sizeof buffer)) > 0; bytes += n) {
    if (!first) first = now() - start;
    if (write(out, buffer, n) != n) die("write");
  }
  int status;
  struct rusage usage;
  if (wait4(pid, &status, 0, &usage) < 0) die("wait4");
  long long end = now() - start;
  long long cpu = (usage.ru_utime.tv_sec + usage.ru_stime.tv_sec) * 1000000000LL +
                  (usage.ru_utime.tv_usec + usage.ru_stime.tv_usec) * 1000LL;
  printf("%lld %lld %lld %ld %d %lld\n", first, end, cpu, usage.ru_maxrss,
         WIFEXITED(status) ? WEXITSTATUS(status) : -1, bytes);
}
