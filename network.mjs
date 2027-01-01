// What stands between this PC and a server on the network of a company or a hotel. A browser shows it, a program only fails.
import tls from 'node:tls';

const WALLS = {
  certificate: {
    ko: '서버의 인증서를 믿을 수 없습니다. 회사 네트워크라면 회사의 인증서가 Windows에 설치되어 있어야 합니다. 이 PC의 날짜와 시각도 확인하세요.',
    en: 'The certificate of the server is not trusted. On a company network, the certificate of the company has to be installed in Windows. Check the date and time of this PC as well.',
  },
  proxy: {
    ko: '이 네트워크의 프록시가 로그인을 요구합니다(407). 네트워크 관리자에게 문의하거나 다른 네트워크에서 다시 시도하세요.',
    en: 'The proxy of this network asks for a sign-in (407). Ask the administrator of the network, or try again on another one.',
  },
  redirect: {
    ko: '요청이 다른 주소로 넘어갔습니다. 이 네트워크에 로그인 페이지가 있는지 브라우저에서 서버 주소를 열어 확인하세요.',
    en: 'The request was sent on to another address. Open the server address in a browser: this network may have a sign-in page.',
  },
};

/** Why a fetch failed, in words for the owner, or undefined when it does not tell. */
export function wall(e) {
  if (e?.message !== 'fetch failed') return;
  for (let { cause } = e; cause; { cause } = cause) {
    const { code, message } = cause;
    // ERR_SSL… is something else, such as a server that wants a certificate of this PC.
    if (/^(?!ERR_SSL).*(CERT|SIGNATURE)/.test(code)) return WALLS.certificate;
    // fetch turns the 407 of a proxy on the way into an error without a word or a code. A proxy set for this program is named.
    if (!message && !code || /\(407\)/.test(message)) return WALLS.proxy;
    if (message === 'unexpected redirect') return WALLS.redirect;
  }
}

export const untrusted = e => wall(e) === WALLS.certificate;
/** Windows holds certificates that Node does not know, such as the one with which a company reads HTTPS. */
export const trustSystem = () => tls.setDefaultCACertificates?.([...tls.getCACertificates(), ...tls.getCACertificates('system')]);
