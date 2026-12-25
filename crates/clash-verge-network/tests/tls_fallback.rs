use clash_verge_network::NetworkClient;
use rcgen::{CertificateParams, DistinguishedName, DnType, KeyPair};
use rustls::pki_types::{CertificateDer, PrivateKeyDer, PrivatePkcs8KeyDer};
use std::{
    io,
    sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    },
};
use tokio::{io::AsyncWriteExt as _, net::TcpListener, sync::oneshot};
use tokio_rustls::{
    TlsAcceptor,
    rustls::{self, ServerConfig},
};

async fn self_signed_tls_server() -> io::Result<(
    String,
    oneshot::Sender<()>,
    Arc<AtomicUsize>,
    tokio::task::JoinHandle<()>,
)> {
    let mut params =
        CertificateParams::new(vec!["localhost".to_owned()]).map_err(|error| io::Error::other(error.to_string()))?;
    let mut distinguished_name = DistinguishedName::new();
    distinguished_name.push(DnType::CommonName, "clash-verge-network test");
    params.distinguished_name = distinguished_name;
    let key_pair = KeyPair::generate().map_err(|error| io::Error::other(error.to_string()))?;
    let certificate = params
        .self_signed(&key_pair)
        .map_err(|error| io::Error::other(error.to_string()))?;

    let server_config = ServerConfig::builder_with_provider(Arc::new(rustls::crypto::aws_lc_rs::default_provider()))
        .with_safe_default_protocol_versions()
        .map_err(|error| io::Error::other(error.to_string()))?
        .with_no_client_auth()
        .with_single_cert(
            vec![CertificateDer::from(certificate.der().to_vec())],
            PrivateKeyDer::Pkcs8(PrivatePkcs8KeyDer::from(key_pair.serialize_der())),
        )
        .map_err(|error| io::Error::other(error.to_string()))?;
    let acceptor = TlsAcceptor::from(Arc::new(server_config));
    let listener = TcpListener::bind(("127.0.0.1", 0)).await?;
    let address = listener.local_addr()?;
    let (shutdown_tx, mut shutdown_rx) = oneshot::channel();
    let accepted = Arc::new(AtomicUsize::new(0));
    let accepted_counter = Arc::clone(&accepted);
    let task = tokio::spawn(async move {
        loop {
            let stream = tokio::select! {
                _ = &mut shutdown_rx => break,
                result = listener.accept() => match result {
                    Ok((stream, _)) => stream,
                    Err(_) => break,
                },
            };
            accepted_counter.fetch_add(1, Ordering::Relaxed);
            let handshake = tokio::select! {
                _ = &mut shutdown_rx => break,
                result = acceptor.accept(stream) => result,
            };
            let Ok(mut stream) = handshake else {
                continue;
            };
            let _ = stream
                .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok")
                .await;
        }
    });

    Ok((
        format!("https://{address}/certificate/root"),
        shutdown_tx,
        accepted,
        task,
    ))
}

#[tokio::test]
async fn real_tls_handshake_preserves_certificate_failure_without_fallback() {
    let (url, shutdown_tx, accepted, server) = self_signed_tls_server().await.expect("start TLS server");
    let result = NetworkClient::builder()
        .build()
        .expect("build network client")
        .get(&url)
        .await;
    let _ = shutdown_tx.send(());
    server.await.expect("join TLS server");

    let count = accepted.load(Ordering::Relaxed);
    assert!(
        (1..=2).contains(&count),
        "expected 1 or 2 TLS handshake attempts, got {count}"
    );

    let error = result.expect_err("self-signed certificate should fail verification");
    let message = format!("{error:#}").to_ascii_lowercase();
    assert!(
        message.contains("invalid peer certificate"),
        "missing certificate details in real TLS error: {message}"
    );
    assert!(
        !message.contains("connection reset"),
        "unexpected connection reset instead of certificate error: {message}"
    );

    if message.contains("unknownissuer") {
        // Linux and Windows platform verifiers report UnknownIssuer, triggering static webpki roots fallback.
        assert!(
            message.contains("static webpki roots fallback failed"),
            "expected static webpki roots fallback failure for UnknownIssuer: {message}"
        );
        assert!(
            error.chain().any(|source| {
                let text = source.to_string().to_ascii_lowercase();
                text.contains("invalid peer certificate") && text.contains("unknownissuer")
            }),
            "platform verifier error chain missing UnknownIssuer: {message}"
        );
    } else {
        // macOS Security.framework reports "not trusted" and must not trigger static root fallback.
        assert!(
            message.contains("not trusted"),
            "missing 'not trusted' detail in platform TLS error: {message}"
        );
        assert!(!message.contains("static webpki roots fallback failed"));
    }
}
