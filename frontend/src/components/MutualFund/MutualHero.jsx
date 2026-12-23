import PageHero from '../common/PageHero';
import heroImg from '../../assets/BannerImg/MutualFunds.webp';

const MutualHero = () => (
 <PageHero
    image={heroImg}
    label="Mutual Funds:"
    text="Invest and help your money grow."
    buttonText="Explore Now"
    // href="https://groww.in/mutual-funds" // 👈 yahan asli link daalo
  />
);

export default MutualHero;