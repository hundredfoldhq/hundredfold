class Hundredfold < Formula
  desc "Lightweight AI gateway daemon orchestrating Claude Code and Codex"
  homepage "https://github.com/hundredfoldhq/hundredfold"
  url "https://registry.npmjs.org/hundredfold/-/hundredfold-0.33.3.tgz"
  sha256 "fb1f9e471878603c286fb5fa25791cb3a1a98f4ad427dddde1f45a9681f9a5c8"
  license "MIT"

  livecheck do
    url "https://registry.npmjs.org/hundredfold"
    regex(/"latest":\s*"(\d+(?:\.\d+)+)"/)
  end

  depends_on "node@22"

  def install
    # Homebrew skips install scripts, and must: better-sqlite3 and node-pty carry
    # their binaries in the npm package, while node-pty's script would delete them
    # and compile under the --build-from-source that std_npm_args passes.
    system "npm", "install", *std_npm_args
    bin.install_symlink libexec.glob("bin/*")
  end

  def caveats
    <<~EOS
      To get started, run:
        hundredfold setup

      Then start the gateway daemon:
        hundredfold start

      The web dashboard will be available at http://localhost:7777
    EOS
  end

  test do
    assert_match version.to_s, shell_output("#{bin}/hundredfold --version")
    assert_match "Usage", shell_output("#{bin}/hundredfold --help")

    cd libexec/"lib/node_modules/hundredfold" do
      # Must OPEN a database, not just require the module. better-sqlite3 loads
      # its addon inside the Database constructor, so a bare
      # require('better-sqlite3') passes even with no addon that works -- which
      # is exactly how a broken install shipped undetected.
      system Formula["node@22"].opt_bin/"node", "-e", "new (require('better-sqlite3'))(':memory:').close()"

      # Likewise require('node-pty') passes while spawn-helper is not executable.
      # Only a real spawn posix_spawns the helper binary.
      system Formula["node@22"].opt_bin/"node", "-e", <<~JS
        const pty = require('node-pty');
        pty.spawn('/bin/echo', ['ok'], {}).kill();
      JS
    end
  end
end
