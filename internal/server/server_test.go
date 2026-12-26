package server

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/gobwas/ws"
	"github.com/gobwas/ws/wsutil"
	"github.com/stenic/ledger/internal/auth"
	"github.com/stenic/ledger/internal/pkg/client"
)

const indexHTML = "<html><body>ledger ui</body></html>"

// startServer runs the real server, with the full middleware chain, against a
// temporary sqlite database and returns its address.
func startServer(t *testing.T) string {
	t.Helper()

	migrations, err := filepath.Abs("../../migrations")
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	if err := os.CopyFS(filepath.Join(dir, "migrations"), os.DirFS(migrations)); err != nil {
		t.Fatal(err)
	}
	static := filepath.Join(dir, "static")
	if err := os.MkdirAll(static, 0o755); err != nil {
		t.Fatal(err)
	}
	for name, body := range map[string]string{"index.html": indexHTML, "app.js": "console.log('app')"} {
		if err := os.WriteFile(filepath.Join(static, name), []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	// The database and the migrations are resolved from the working directory.
	t.Chdir(dir)
	t.Setenv("MYSQL_DSN", "")
	t.Setenv("AUTH_INSECURE", "")
	t.Setenv("JWT_SECRET", "test-secret")

	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr := l.Addr().String()
	l.Close()

	errs := make(chan error, 1)
	go func() {
		errs <- NewServer(ServerOpts{StaticAssetPath: static, OidcClientID: "ledger-ui"}).Listen(addr)
	}()

	for deadline := time.Now().Add(10 * time.Second); time.Now().Before(deadline); {
		select {
		case err := <-errs:
			t.Fatalf("server stopped: %v", err)
		default:
		}
		if res, err := http.Get("http://" + addr + "/healthz"); err == nil {
			res.Body.Close()
			return addr
		}
		time.Sleep(50 * time.Millisecond)
	}
	t.Fatal("server did not become ready")
	return ""
}

func clientToken(t *testing.T) string {
	t.Helper()
	c, err := client.CreateClient("test-client")
	if err != nil {
		t.Fatal(err)
	}
	token, err := auth.GenerateToken(c.Username, func(claims *auth.Claims) {
		claims.Issuer = client.LocalClientIssuer
		claims.ID = c.ID
	})
	if err != nil {
		t.Fatal(err)
	}
	return token
}

func get(t *testing.T, url string) (int, string) {
	t.Helper()
	res, err := http.Get(url)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	body, err := io.ReadAll(res.Body)
	if err != nil {
		t.Fatal(err)
	}
	return res.StatusCode, string(body)
}

func graphql(t *testing.T, addr, token, query string) string {
	t.Helper()
	payload, err := json.Marshal(map[string]string{"query": query})
	if err != nil {
		t.Fatal(err)
	}
	req, err := http.NewRequest(http.MethodPost, "http://"+addr+"/query", bytes.NewReader(payload))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", "application/json")
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	body, err := io.ReadAll(res.Body)
	if err != nil {
		t.Fatal(err)
	}
	return string(body)
}

// The server keeps its state in globals and cannot be stopped, so all cases
// share a single instance.
func TestServer(t *testing.T) {
	addr := startServer(t)
	base := "http://" + addr
	token := clientToken(t)

	for _, tt := range []struct{ name, path, want string }{
		{"health", "/healthz", `"ok"`},
		{"index", "/", indexHTML},
		{"static asset", "/app.js", "console.log('app')"},
		{"unknown path serves the ui", "/settings", indexHTML},
		{"oidc config", "/auth/config", `{"authority":"","client_id":"ledger-ui"}`},
	} {
		t.Run(tt.name, func(t *testing.T) {
			status, body := get(t, base+tt.path)
			if status != http.StatusOK || body != tt.want {
				t.Errorf("GET %s = %d %q, want 200 %q", tt.path, status, body, tt.want)
			}
		})
	}

	t.Run("gzip", func(t *testing.T) {
		req, err := http.NewRequest(http.MethodGet, base+"/", nil)
		if err != nil {
			t.Fatal(err)
		}
		// Setting the header by hand disables transparent decompression.
		req.Header.Set("Accept-Encoding", "gzip")
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		if got := res.Header.Get("Content-Encoding"); got != "gzip" {
			t.Fatalf("Content-Encoding = %q, want gzip", got)
		}
		r, err := gzip.NewReader(res.Body)
		if err != nil {
			t.Fatal(err)
		}
		body, err := io.ReadAll(r)
		if err != nil {
			t.Fatal(err)
		}
		if string(body) != indexHTML {
			t.Errorf("body = %q, want %q", body, indexHTML)
		}
	})

	t.Run("graphql requires a token", func(t *testing.T) {
		for _, tkn := range []string{"", "invalid.token.value"} {
			if body := graphql(t, addr, tkn, "{ totalVersions }"); !strings.Contains(body, "access denield") {
				t.Errorf("token %q: body = %s, want access denied", tkn, body)
			}
		}
	})

	// Covers the hijacked connection behind the gzip middleware: the client is
	// told to refresh once a version is added.
	t.Run("websocket notifies about new versions", func(t *testing.T) {
		dialer := ws.Dialer{
			Timeout: 5 * time.Second,
			// Browsers send this on the upgrade request as well.
			Header: ws.HandshakeHeaderHTTP{"Accept-Encoding": []string{"gzip, deflate, br"}},
		}
		conn, _, _, err := dialer.Dial(context.Background(), "ws://"+addr+"/socket")
		if err != nil {
			t.Fatal(err)
		}
		defer conn.Close()
		if err := wsutil.WriteClientText(conn, []byte("Bearer "+token)); err != nil {
			t.Fatal(err)
		}

		body := graphql(t, addr, token, `mutation {
			createVersion(input: {application: "app", environment: "test", location: "eu", version: "1.0.0"}) { version }
		}`)
		if want := `{"data":{"createVersion":{"version":"1.0.0"}}}`; body != want {
			t.Fatalf("createVersion = %s, want %s", body, want)
		}
		if body, want := graphql(t, addr, token, "{ totalVersions }"), `{"data":{"totalVersions":1}}`; body != want {
			t.Errorf("totalVersions = %s, want %s", body, want)
		}

		// The server refreshes its count every 5 seconds.
		if err := conn.SetReadDeadline(time.Now().Add(15 * time.Second)); err != nil {
			t.Fatal(err)
		}
		msg, err := wsutil.ReadServerText(conn)
		if err != nil {
			t.Fatal(err)
		}
		if string(msg) != "refreshVersions" {
			t.Errorf("message = %q, want refreshVersions", msg)
		}
	})
}
